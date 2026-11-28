// A machine that never says where its mirror of the shared folder is holds nobody up: after a
// deadline the thread's places carry on with the folder here and no mirror path.
import { describe, expect, it } from "@effect/vitest";
import { HostId, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerHost } from "../host/worker-host.ts";
import { makeSharedFolders, SHARED_OPEN_WAIT } from "./shared-folders.ts";

const REMOTE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");

describe("a thread's shared folder on a machine that stalls", () => {
  it.effect("is placed without the machine's mirror once the deadline passes", () =>
    Effect.gen(function* () {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-shared-stall-")));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      );
      const asked = yield* Deferred.make<void>();
      const host = {
        id: REMOTE,
        shared: { open: () => Effect.andThen(Deferred.succeed(asked, undefined), Effect.never) },
      } as unknown as WorkerHost;
      const folders = yield* makeSharedFolders(join(dir, "data"), {
        get: () => Effect.succeed(host),
      });
      const thread = {
        id: ThreadId.make("t-1"),
        workspaceId: WS,
        checkout: { kind: "worktree", path: "/work", hostId: REMOTE },
      } as unknown as Thread;
      const placing = yield* Effect.forkScoped(folders.placesOf(thread));
      yield* Deferred.await(asked);
      yield* Effect.yieldNow;
      yield* TestClock.adjust(SHARED_OPEN_WAIT);
      // Before this change it waited for the machine for ever, and so did the reads behind it.
      const places = yield* Fiber.join(placing);
      expect(places?.here).toBe(join(dir, "data", "shared", WS));
      expect(places?.there).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});
