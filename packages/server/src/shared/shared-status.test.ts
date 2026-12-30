import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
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
  name: "shared_status" | "shared_get",
  input: unknown,
) => tools.find((tool) => tool.descriptor.name === name)!.handle(THREAD, input, {});

it("dates a zero count so it cannot promise that a newer file was sent", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* folders();
        const mirror = yield* f.forSession(threadOn(REMOTE));
        yield* write(mirror!, "new.md", "after the last round");
        expect(yield* call(sharedFolderTools(store, f), "shared_status", {})).toMatchObject({
          comparedAt: expect.any(String),
          notYetSent: 0,
          note: expect.stringContaining("may still be unsent"),
        });
      }),
    ),
  );
});

describe("shared_get", () => {
  it("answers once files written elsewhere are on the control plane and in the caller's copy", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders({ every: "1 hour" });
          const mirror = (yield* f.forSession(threadOn(REMOTE)))!;
          const own = (yield* f.folderOf(WS))!;
          const tools = sharedFolderTools(store, f, "20 millis");
          const waiting = yield* Effect.forkScoped(
            call(tools, "shared_get", { paths: ["<shared>/late.md", "late.md"], waitSeconds: 10 }),
          );
          yield* Effect.sleep("150 millis");
          yield* write(own, "late.md", "here at last");
          expect(yield* Fiber.join(waiting)).toEqual({
            files: [{ path: "<shared>/late.md", here: true, sha256: sha("here at last") }],
          });
          expect(yield* Effect.promise(() => readFile(join(mirror, "late.md"), "utf8"))).toBe(
            "here at last",
          );
          expect(
            yield* call(tools, "shared_get", { paths: [join(mirror, "late.md")] }),
          ).toMatchObject({ files: [{ here: true }] });
        }),
      ),
    );
  });

  it("brings a file the control plane has without waitSeconds, but doesn't wait for one nobody wrote", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders({ every: "1 hour" });
          const mirror = (yield* f.forSession(threadOn(REMOTE)))!;
          const own = (yield* f.folderOf(WS))!;
          yield* write(own, "there.md", "on the control plane");
          const tools = sharedFolderTools(store, f, "20 millis");
          expect(
            yield* call(tools, "shared_get", { paths: ["there.md", "<shared>/never.md"] }),
          ).toEqual({
            files: [
              { path: "<shared>/there.md", here: true, sha256: sha("on the control plane") },
              { path: "<shared>/never.md", here: false, onControlPlane: false },
            ],
          });
          expect(yield* Effect.promise(() => readFile(join(mirror, "there.md"), "utf8"))).toBe(
            "on the control plane",
          );
        }),
      ),
    );
  });

  it("says a file is on the control plane but not here when its copy doesn't arrive in time", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders({ every: "1 hour", slowWrites: (p) => p === "slow.md" });
          yield* f.forSession(threadOn(REMOTE));
          const own = (yield* f.folderOf(WS))!;
          yield* write(own, "slow.md", "on its way");
          const tools = sharedFolderTools(store, f, "20 millis", "200 millis");
          expect(yield* call(tools, "shared_get", { paths: ["slow.md"] })).toEqual({
            files: [{ path: "<shared>/slow.md", here: false, onControlPlane: true }],
          });
        }),
      ),
    );
  });

  it("brings every file under a prefix, and only those", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders({ every: "1 hour" });
          const mirror = (yield* f.forSession(threadOn(REMOTE)))!;
          const own = (yield* f.folderOf(WS))!;
          yield* Effect.promise(() => mkdir(join(own, "frames"), { recursive: true }));
          yield* write(own, "frames/1.png", "one");
          yield* write(own, "frames/2.png", "two");
          yield* write(own, "framesake.md", "not under it");
          const tools = sharedFolderTools(store, f, "20 millis");
          const answer = yield* call(tools, "shared_get", { prefix: "<shared>/frames/" });
          expect(answer).toEqual({
            files: [
              { path: "<shared>/frames/1.png", here: true, sha256: sha("one") },
              { path: "<shared>/frames/2.png", here: true, sha256: sha("two") },
            ],
          });
          expect(yield* Effect.promise(() => readFile(join(mirror, "frames/2.png"), "utf8"))).toBe(
            "two",
          );
        }),
      ),
    );
  });

  it("refuses a path outside the shared folder, and a call naming neither paths nor a prefix", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders();
          yield* f.forSession(threadOn(REMOTE));
          const tools = sharedFolderTools(store, f);
          for (const input of [
            { paths: ["/etc/hosts"] },
            { paths: ["<shared>/../x"] },
            { paths: ["a/../../x"] },
            { prefix: "../" },
            {},
            { paths: ["a.md"], prefix: "b" },
          ]) {
            const refused = yield* call(tools, "shared_get", input).pipe(Effect.flip);
            expect(refused._tag).toBe("AppToolError");
          }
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
