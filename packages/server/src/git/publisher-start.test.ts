import { afterEach, describe, expect, it } from "@effect/vitest";
import { type GitState, HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { type WorkerHost, WorkerHosts } from "../host/worker-host.ts";
import { ServerAnswers } from "../platform/after-start.ts";
import { RuntimeTestLayer } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { gitPlatformTest } from "./platform.ts";
import { GitStatePublisher, GitStatePublisherLive } from "./publisher.ts";
import { eventually, hasGit, makeRepo, removeDir, tempDir } from "./test-repo.ts";

const MACHINE = HostId.make("m-0123456789abcdef01234567");

const THREADS = 12;

const state: GitState = {
  repo: true,
  branch: "topic",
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

describe.skipIf(!hasGit)("the folders of a start", () => {
  it.live("are read after the server answers, a few at a time", () => {
    const reads = { begun: 0, now: 0, most: 0 };
    const read = Effect.acquireUseRelease(
      Effect.sync(() => {
        reads.begun += 1;
        reads.now += 1;
        reads.most = Math.max(reads.most, reads.now);
      }),
      () => Effect.as(Effect.yieldNow, state),
      () => Effect.sync(() => void (reads.now -= 1)),
    );
    const machine = {
      id: MACHINE,
      git: {
        local: () => read,
        snapshot: () => read,
        present: () => Effect.succeed(true),
        watch: () => Stream.never,
      },
    } as unknown as WorkerHost;
    const base = RuntimeTestLayer.pipe(Layer.provideMerge(gitPlatformTest({})));
    const publisherLive = GitStatePublisherLive.pipe(
      Layer.provide(
        Layer.effect(
          WorkerHosts,
          Effect.map(Effect.service(WorkerHosts), (hosts) =>
            WorkerHosts.fromHosts(hosts.local, [machine]),
          ),
        ),
      ),
    );
    return Effect.gen(function* () {
      const dir = tempDir();
      dirs.push(dir);
      const root = makeRepo(dir);
      const runtimes = yield* ThreadRuntimes;
      const threads = yield* Effect.forEach(
        Array.from({ length: THREADS }, (_, at) => `${root}/thread-${at}`),
        (path) =>
          Effect.gen(function* () {
            const created = yield* runtimes.create({
              projectRoot: root,
              checkout: { kind: "main", path: root },
            });
            return yield* runtimes.updateThread(created.id, (t) => ({
              ...t,
              checkout: { ...t.checkout, path, hostId: MACHINE },
            }));
          }),
      );
      const answering = yield* Latch.make(false);
      yield* Effect.gen(function* () {
        const publisher = yield* GitStatePublisher;
        yield* Effect.forEach(Array.from({ length: 200 }), () => Effect.yieldNow);
        expect(reads.begun).toBe(0);

        yield* answering.open;
        yield* Effect.forEach(threads, (thread) =>
          eventually("its state", publisher.stateForThread(thread)),
        );
        expect(reads.begun).toBeGreaterThanOrEqual(THREADS);
        expect(reads.most).toBeLessThanOrEqual(4);
      }).pipe(Effect.provide(publisherLive), Effect.provideService(ServerAnswers, answering.await));
    }).pipe(Effect.scoped, Effect.provide(base));
  });
});
