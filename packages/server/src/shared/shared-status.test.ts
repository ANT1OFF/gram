import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharedFolderTools } from "../app-tools/file-tools.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { sharedOnHost } from "./host-shared.ts";
import { makeSharedFolders, unarrivedFiles } from "./shared-folders.ts";

// What a session can learn of its copy of the shared folder: the numbers the last round found,
// a wait for one file, and the line a report gains when files written on its machine are late.

let dir: string;
const REMOTE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");
const THREAD = ThreadId.make("t-1");

const threadOn = (hostId: HostId | undefined): Thread =>
  ({
    id: THREAD,
    workspaceId: WS,
    checkout: { path: "/work", ...(hostId === undefined ? {} : { hostId }) },
  }) as unknown as Thread;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-status-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const folders = (
  options: {
    steps?: number;
    every?: Duration.Input;
    slowWrites?: (path: string) => boolean;
  } = {},
) => {
  const plain = sharedOnHost(join(dir, "host"));
  const shared = {
    ...plain,
    write: (workspaceId: WorkspaceId, write: Parameters<typeof plain.write>[1]) =>
      options.slowWrites?.(write.path)
        ? Effect.sleep("5 seconds").pipe(Effect.andThen(plain.write(workspaceId, write)))
        : plain.write(workspaceId, write),
  };
  const get = (id: HostId) =>
    id === REMOTE
      ? Effect.succeed({ id, shared } as unknown as WorkerHost)
      : Effect.fail(new HostUnavailable({ hostId: id, message: "away" }));
  return makeSharedFolders(
    join(dir, "data"),
    { get },
    options.every ?? "1 hour",
    { round: "10 seconds", firstCopy: "10 seconds" },
    { steps: options.steps ?? 200, within: "20 seconds" },
  );
};

const write = (root: string, path: string, text: string, ageS = 0) =>
  Effect.promise(async () => {
    await writeFile(join(root, path), text);
    if (ageS > 0) {
      const at = new Date(Date.now() - ageS * 1000);
      await utimes(join(root, path), at, at);
    }
  });

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const store: Pick<ThreadStoreShape, "getThread"> = {
  getThread: () => Effect.succeed(threadOn(REMOTE)),
};

describe("a copy's state", () => {
  it("counts what has arrived and what is owed each way, round by round", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders({ steps: 1 });
          const own = (yield* f.folderOf(WS))!;
          for (const [n, name] of ["a.md", "b.md", "c.md"].entries())
            yield* write(own, name, `file ${name}`, 100 - n);
          const { path } = yield* plain(join(dir, "host")).open(WS);
          yield* write(path, "mine.md", "from the machine");

          // One step a round: the machine's own file goes first, so nothing has come down yet.
          yield* f.forSession(threadOn(REMOTE));
          const first = (yield* f.statusOf(threadOn(REMOTE)))!;
          expect(first).toMatchObject({
            hostId: REMOTE,
            files: 3,
            arrived: 0,
            owedDown: 3,
            owedUp: 0,
            unsent: [],
            atLimit: [],
            refused: false,
          });
          expect(first.inStepAt).toBeUndefined();
          expect(first.checkedAt).toBeTypeOf("number");

          const places = (yield* f.placesOf(threadOn(REMOTE)))!;
          yield* places.inStep;
          expect(yield* f.statusOf(threadOn(REMOTE))).toMatchObject({
            files: 4,
            arrived: 2,
            owedDown: 2,
          });
          yield* places.inStep;
          yield* places.inStep;
          const done = (yield* f.statusOf(threadOn(REMOTE)))!;
          expect(done).toMatchObject({ files: 4, arrived: 4, owedDown: 0, owedUp: 0 });
          expect(done.inStepAt).toBe(done.checkedAt);
          expect(done.bytes).toBe(
            ["file a.md", "file b.md", "file c.md", "from the machine"].reduce(
              (sum, text) => sum + Buffer.byteLength(text),
              0,
            ),
          );
        }),
      ),
    );
  });

  it("names the machine's files the control plane still lacks", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders({ steps: 1 });
          yield* f.forSession(threadOn(REMOTE));
          const { path } = yield* plain(join(dir, "host")).open(WS);
          yield* write(path, "one.md", "1", 30);
          yield* write(path, "two.md", "2", 20);
          yield* write(path, "three.md", "3", 10);
          yield* (yield* f.placesOf(threadOn(REMOTE)))!.inStep;
          const status = (yield* f.statusOf(threadOn(REMOTE)))!;
          expect(status.owedUp).toBe(2);
          expect([...status.unsent].toSorted()).toEqual(["one.md", "two.md"]);
        }),
      ),
    );
  });

  it("reads the folder here for a thread on this machine", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders();
          const own = (yield* f.folderOf(WS))!;
          yield* write(own, "a.md", "12345");
          expect(yield* f.statusOf(threadOn(undefined))).toEqual({
            files: 1,
            bytes: 5,
            atLimit: [],
            unsent: [],
            refused: false,
          });
        }),
      ),
    );
  });
});

const plain = (root: string) => sharedOnHost(root);

const call = (
  tools: ReturnType<typeof sharedFolderTools>,
  name: "shared_status" | "shared_wait",
  input: unknown,
) => tools.find((tool) => tool.descriptor.name === name)!.handle(THREAD, input, {});

describe("shared_wait", () => {
  it("answers once a file written elsewhere is on the control plane and in the caller's copy", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders({ every: "20 millis" });
          const mirror = (yield* f.forSession(threadOn(REMOTE)))!;
          const own = (yield* f.folderOf(WS))!;
          const tools = sharedFolderTools(store, f, "20 millis");
          const waiting = yield* Effect.forkScoped(
            call(tools, "shared_wait", { path: "<shared>/late.md", timeoutSeconds: 10 }),
          );
          yield* Effect.sleep("150 millis");
          yield* write(own, "late.md", "here at last");
          const answer = yield* Fiber.join(waiting);
          expect(answer).toMatchObject({ arrived: true, sha256: sha("here at last") });
          expect(yield* Effect.promise(() => readFile(join(mirror, "late.md"), "utf8"))).toBe(
            "here at last",
          );
          expect(
            yield* call(tools, "shared_wait", { path: join(mirror, "late.md"), timeoutSeconds: 0 }),
          ).toMatchObject({ arrived: true });
        }),
      ),
    );
  });

  it("times out on a file that isn't there, and on one not yet in the caller's copy", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders({ every: "20 millis", slowWrites: (p) => p === "slow.md" });
          yield* f.forSession(threadOn(REMOTE));
          const own = (yield* f.folderOf(WS))!;
          const tools = sharedFolderTools(store, f, "20 millis");
          expect(
            yield* call(tools, "shared_wait", { path: "<shared>/never.md", timeoutSeconds: 0.2 }),
          ).toMatchObject({ arrived: false, onControlPlane: false });
          yield* write(own, "slow.md", "on its way");
          expect(
            yield* call(tools, "shared_wait", { path: "<shared>/slow.md", timeoutSeconds: 0.3 }),
          ).toMatchObject({ arrived: false, onControlPlane: true, inThisCopy: false });
        }),
      ),
    );
  });

  it("refuses a path outside the shared folder", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders();
          yield* f.forSession(threadOn(REMOTE));
          const tools = sharedFolderTools(store, f);
          const outside = yield* call(tools, "shared_wait", { path: "/etc/hosts" }).pipe(
            Effect.flip,
          );
          expect(outside._tag).toBe("AppToolError");
          const escaping = yield* call(tools, "shared_wait", { path: "<shared>/../x" }).pipe(
            Effect.flip,
          );
          expect(escaping._tag).toBe("AppToolError");
        }),
      ),
    );
  });
});

describe("a report from another machine", () => {
  it("says which files written there haven't arrived, and nothing once they have", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const cut = yield* folders({ steps: 1 });
          yield* cut.forSession(threadOn(REMOTE));
          const { path } = yield* plain(join(dir, "host")).open(WS);
          yield* write(path, "a.md", "a", 30);
          yield* write(path, "b.md", "b", 20);
          yield* write(path, "c.md", "c", 10);
          const line = yield* unarrivedFiles(cut, threadOn(REMOTE));
          expect(line).toContain("<shared>/a.md");
          expect(line).toContain("<shared>/b.md");
          expect(line).not.toContain("c.md");
          expect(yield* unarrivedFiles(cut, threadOn(undefined))).toBeUndefined();
        }),
      ),
    );
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const whole = yield* folders();
          expect(yield* unarrivedFiles(whole, threadOn(REMOTE))).toBeUndefined();
          expect(
            yield* Effect.promise(() => readFile(join(dir, "data", "shared", WS, "b.md"), "utf8")),
          ).toBe("b");
        }),
      ),
    );
  });
});
