import { afterEach, describe, expect, it } from "@effect/vitest";
import { type GitState, HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import { makeStopMarks } from "../host/stop-marks.ts";
import { type WorkerHost, WorkerHosts } from "../host/worker-host.ts";
import { RuntimeTestLayer } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { gitPlatformTest } from "./platform.ts";
import { GitStatePublisher, GitStatePublisherLive } from "./publisher.ts";
import { eventually, hasGit, makeRepo, removeDir, tempDir } from "./test-repo.ts";

const MACHINE = HostId.make("m-0123456789abcdef01234567");

const onMachine: GitState = {
  repo: true,
  branch: "on-the-machine",
  worktree: true,
  head: "f".repeat(40),
  changesToken: "machine",
  changedFiles: 0,
  behindBase: 0,
  aheadBase: 0,
  conflicts: false,
};

const dirs: Array<string> = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe.skipIf(!hasGit)("a folder its machine's resume still owes", () => {
  it.live("isn't called missing until the resume is over", () => {
    const stops = makeStopMarks();
    const disk = { there: true };
    const machine = {
      id: MACHINE,
      git: {
        local: () => Effect.succeed(onMachine),
        snapshot: () => Effect.succeed(onMachine),
        present: () => Effect.sync(() => disk.there),
        watch: () => Stream.never,
      },
    } as unknown as WorkerHost;
    const layer = GitStatePublisherLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(RemoteHosts, { stops } as unknown as RemoteHostsShape),
          Layer.effect(
            WorkerHosts,
            Effect.map(Effect.service(WorkerHosts), (hosts) =>
              WorkerHosts.fromHosts(hosts.local, [machine]),
            ),
          ),
        ),
      ),
      Layer.provideMerge(RuntimeTestLayer),
      Layer.provideMerge(gitPlatformTest({})),
    );
    return Effect.gen(function* () {
      const dir = tempDir();
      dirs.push(dir);
      const root = makeRepo(dir);
      const runtimes = yield* ThreadRuntimes;
      const publisher = yield* GitStatePublisher;
      const created = yield* runtimes.create({
        projectRoot: root,
        checkout: { kind: "main", path: root },
      });
      const thread = yield* runtimes.updateThread(created.id, (t) => ({
        ...t,
        checkout: { ...t.checkout, hostId: MACHINE },
      }));
      yield* publisher.sync;
      yield* eventually("its state", publisher.stateForThread(thread));

      disk.there = false;
      stops.expect(MACHINE);
      stops.back(MACHINE);
      yield* publisher.refresh(root, { remote: false });
      const owed = yield* publisher.stateForThread(thread);
      expect(owed?.missing).toBeUndefined();
      expect(owed?.branch).toBe("on-the-machine");

      stops.resumed(MACHINE);
      yield* publisher.refresh(root, { remote: false });
      expect((yield* publisher.stateForThread(thread))?.missing).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer));
  });
});
