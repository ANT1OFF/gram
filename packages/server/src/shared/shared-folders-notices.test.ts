import { HostId, InvalidState, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import { SHARED_FILES_MAX, type SharedListing } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ServerConfig } from "../config.ts";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { type WorkerHost, WorkerHosts, type WorkerHostsShape } from "../host/worker-host.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { type HostShared, sharedOnHost } from "./host-shared.ts";
import { makeSharedFolders, SharedFolders, type SharedNotice } from "./shared-folders.ts";

let dir: string;
const REMOTE = HostId.make("machine-1");
const GONE = HostId.make("machine-gone");
const WS = WorkspaceId.make("ws-1");
const hex = (id: string) => Buffer.from(id).toString("hex");

const threadOn = (hostId: HostId): Thread =>
  ({
    id: ThreadId.make("t-1"),
    workspaceId: WS,
    checkout: { path: "/work", hostId },
  }) as unknown as Thread;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-notices-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/**
 * A machine whose mirror lists `count.files` files it can't send: each round reads the same
 * listing, so only the count changes between rounds.
 */
const machineListing = (count: { files: number }): HostShared => {
  const refuse = Effect.fail(new InvalidState({ message: "not in this test" }));
  return {
    open: () => Effect.succeed({ path: join(dir, "host") }),
    list: () =>
      Effect.sync((): SharedListing => ({
        entries: Array.from({ length: count.files }, (_, n) => ({
          path: `work/${n}.md`,
          size: 1,
          mtimeMs: 1,
          sha256: n.toString(16).padStart(64, "0"),
        })),
        held: [],
        complete: count.files < SHARED_FILES_MAX,
        mirror: "0123456789abcdef",
      })),
    read: () => refuse,
    write: () => refuse,
    remove: () => refuse,
  };
};

const hostsWith = (shared: HostShared, paired: (id: HostId) => boolean = () => true) => ({
  get: (id: HostId) => Effect.succeed({ id, shared } as unknown as WorkerHost),
  paired,
});

describe("shared folder notices", () => {
  it("tells once at the threshold and once at the limit, and not again after a restart", async () => {
    const count = { files: Math.floor(SHARED_FILES_MAX * 0.8) - 1 };
    const told: SharedNotice[] = [];
    const run = (rounds: (folders: SharedFolders["Service"]) => Effect.Effect<void>) =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const folders = yield* makeSharedFolders(
              join(dir, "data"),
              hostsWith(machineListing(count)),
              "1 hour",
              { round: "10 seconds", firstCopy: "10 seconds" },
            );
            yield* Effect.forkScoped(
              folders.notices.pipe(
                Stream.runForEach((notice) => Effect.sync(() => told.push(notice))),
              ),
              { startImmediately: true },
            );
            yield* Effect.yieldNow;
            yield* rounds(folders);
          }),
        ),
      );
    const files = () => told.filter((notice) => notice.kind === "files");

    await run((folders) =>
      Effect.gen(function* () {
        yield* folders.forSession(threadOn(REMOTE));
        expect(files()).toEqual([]);
        count.files = SHARED_FILES_MAX * 0.8;
        yield* folders.flush(REMOTE);
        yield* folders.flush(REMOTE);
        count.files = SHARED_FILES_MAX * 0.9;
        yield* folders.flush(REMOTE);
        expect(files().map((notice) => notice.level)).toEqual(["near"]);
        count.files = SHARED_FILES_MAX;
        yield* folders.flush(REMOTE);
        yield* folders.flush(REMOTE);
        // Dipping just under the limit and back is the same state, not news.
        count.files = SHARED_FILES_MAX - 1;
        yield* folders.flush(REMOTE);
        count.files = SHARED_FILES_MAX;
        yield* folders.flush(REMOTE);
        // The control plane's copy holds none of them, so the limit is the machine's copy's alone.
        expect(files().map((notice) => [notice.level, notice.hostId])).toEqual([
          ["near", undefined],
          ["limit", REMOTE],
        ]);
      }),
    );

    // The same state after a restart is not news either.
    await run((folders) => folders.forSession(threadOn(REMOTE)).pipe(Effect.asVoid));
    expect(files()).toHaveLength(2);

    // Clear of the limit, then past the threshold again: told again.
    count.files = 10;
    await run((folders) =>
      Effect.gen(function* () {
        yield* folders.forSession(threadOn(REMOTE));
        count.files = SHARED_FILES_MAX * 0.8;
        yield* folders.flush(REMOTE);
      }),
    );
    expect(files().map((notice) => notice.level)).toEqual(["near", "limit", "near"]);
  });

  it("tells of the folder once, not once for each machine's copy", async () => {
    const machines = [HostId.make("machine-a"), HostId.make("machine-b"), HostId.make("machine-c")];
    const counts = new Map(machines.map((id, n) => [id, { files: 4002 + n * 2 }]));
    const told: SharedNotice[] = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const folders = yield* makeSharedFolders(
            join(dir, "data"),
            {
              get: (id: HostId) =>
                Effect.succeed({
                  id,
                  name: `named ${id}`,
                  shared: machineListing(counts.get(id)!),
                } as unknown as WorkerHost),
            },
            "1 hour",
            { round: "10 seconds", firstCopy: "10 seconds" },
          );
          yield* Effect.forkScoped(
            folders.notices.pipe(
              Stream.runForEach((notice) => Effect.sync(() => told.push(notice))),
            ),
            { startImmediately: true },
          );
          yield* Effect.yieldNow;
          for (const id of machines) yield* folders.forSession(threadOn(id));
          for (const id of machines) yield* folders.flush(id);
          counts.get(machines[0]!)!.files -= 3;
          for (const id of machines) yield* folders.flush(id);
          expect(told.map((notice) => [notice.kind, notice.level, notice.hostId])).toEqual([
            ["files", "near", undefined],
          ]);

          counts.get(machines[1]!)!.files = SHARED_FILES_MAX;
          for (const id of machines) yield* folders.flush(id);
          expect(told.map((notice) => [notice.kind, notice.level, notice.hostId])).toEqual([
            ["files", "near", undefined],
            ["files", "limit", machines[1]],
          ]);
          expect(told[1]!.text).toContain(`named ${machines[1]}`);
        }),
      ),
    );
  });
});

describe("names a round can't carry", () => {
  it("tells of a name ending in .gram-remote that isn't a stand-in, on either side", async () => {
    const told: SharedNotice[] = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = sharedOnHost(join(dir, "host"));
          const folders = yield* makeSharedFolders(join(dir, "data"), hostsWith(host), "1 hour", {
            round: "10 seconds",
            firstCopy: "10 seconds",
          });
          yield* Effect.forkScoped(
            folders.notices.pipe(
              Stream.runForEach((notice) => Effect.sync(() => told.push(notice))),
            ),
            { startImmediately: true },
          );
          yield* Effect.yieldNow;
          const own = (yield* folders.folderOf(WS))!;
          const { path } = yield* host.open(WS);
          yield* Effect.promise(async () => {
            await writeFile(join(own, "mine.gram-remote"), "my own notes");
            await writeFile(join(path, "edited.png.gram-remote"), "no longer a stand-in");
          });
          yield* folders.forSession(threadOn(REMOTE));
        }),
      ),
    );
    const held = told.filter((notice) => notice.kind === "held").map((notice) => notice.text);
    expect(held.some((text) => text.includes("mine.gram-remote"))).toBe(true);
    expect(held.some((text) => text.includes("edited.png.gram-remote"))).toBe(true);
  });
});

const recordOf = async (hostId: HostId) => {
  const folder = join(dir, "data", "shared-sync", hex(hostId));
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, `${WS}.json`), JSON.stringify({ files: {} }));
};
const records = () =>
  readdir(join(dir, "data", "shared-sync")).then((names) =>
    names.filter((name) => name !== "told.json").toSorted(),
  );

const until = (want: ReadonlyArray<string>) =>
  Effect.promise(records).pipe(
    Effect.repeat({
      until: (names) => JSON.stringify(names) === JSON.stringify(want),
      schedule: Schedule.spaced("10 millis"),
      times: 300,
    }),
  );

describe("a machine's agreement records", () => {
  it("are dropped when the machine is removed, and at start for machines no longer paired", async () => {
    await recordOf(REMOTE);
    await recordOf(GONE);
    const paired = new Set<HostId>([REMOTE]);
    const listeners = new Set<() => void>();
    const remote = {
      watch: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as unknown as RemoteHostsShape;
    const hosts = {
      ...hostsWith(machineListing({ files: 1 }), (id) => paired.has(id)),
    } as unknown as WorkerHostsShape;
    const layer = SharedFolders.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerConfig.layer({ ...TEST_CONFIG, dataDir: join(dir, "data") }),
          Layer.succeed(WorkerHosts, hosts),
          Layer.succeed(RemoteHosts, remote),
        ),
      ),
    );
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const folders = yield* SharedFolders;
          // At start: the machine no longer paired loses its record, the paired one keeps it.
          expect(yield* until([hex(REMOTE)])).toEqual([hex(REMOTE)]);
          yield* folders.forSession(threadOn(REMOTE));
          // Removed for good: the registry changes, and its record goes with it.
          paired.delete(REMOTE);
          for (const listener of listeners) listener();
          expect(yield* until([])).toEqual([]);
        }).pipe(Effect.provide(layer)),
      ),
    );
  });
});
