import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { sqliteProbe } from "../perf/sqlite-probe.ts";
import { RuntimeTestLayer } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { gitPlatformTest } from "./platform.ts";
import { GitStatePublisher, GitStatePublisherLive } from "./publisher.ts";
import { eventually, hasGit, makeRepo, removeDir, tempDir } from "./test-repo.ts";
import { testTools } from "./test-tools.ts";

const roots: Array<string> = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeDir(root);
});

const PublisherLayer = GitStatePublisherLive.pipe(
  Layer.provideMerge(RuntimeTestLayer),
  Layer.provideMerge(
    gitPlatformTest({ tools: testTools({ git: true, gh: "signed-out", claude: false }) }),
  ),
);

describe.skipIf(!hasGit)("GitStatePublisher.observe", () => {
  it.live("replays each thread's last state, without a query for each thread", () =>
    Effect.gen(function* () {
      const dir = tempDir();
      roots.push(dir);
      const root = makeRepo(dir);
      const runtimes = yield* ThreadRuntimes;
      const publisher = yield* GitStatePublisher;
      const create = runtimes.create({
        projectRoot: root,
        checkout: { kind: "main", path: root },
      });
      const threads = [yield* create, yield* create];
      yield* eventually("the first git.state", publisher.stateFor(root));
      const seen: Array<string> = [];
      const record = (into: string) => ({
        onState: (observed: { readonly id: string }) =>
          Effect.sync(() => void seen.push(`${into}:${observed.id}`)),
        onRound: () => Effect.void,
      });
      yield* publisher.observe(record("late"));
      const probe = yield* Effect.acquireRelease(Effect.sync(sqliteProbe), (each) =>
        Effect.sync(each.restore),
      );
      probe.start();
      yield* publisher.observe(record("replayed"), { replay: true });
      const read = probe.stop().calls.map((call) => call.sql);
      expect(seen.toSorted()).toEqual(threads.map(({ id }) => `replayed:${id}`).toSorted());
      expect(read.filter((sql) => /WHERE thread_id = /.test(sql))).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(PublisherLayer)),
  );
});
