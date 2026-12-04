import { describe, expect, it } from "@effect/vitest";
import { CI_RUN_GOING_TEXT, type GitState, type PrCheckRun, type PrStatus } from "@gram/contracts";
import { GitStateRuntime, Pr, Proc } from "@gram/git";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { makeRuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { gitPlatformTest } from "./platform.ts";
import { GitStatePublisher, GitStatePublisherLive } from "./publisher.ts";

const current: { badge: PrStatus | undefined; runs: ReadonlyArray<PrCheckRun> } = {
  badge: undefined,
  runs: [],
};

const badge = (overrides: Partial<PrStatus>): PrStatus => ({
  number: 12,
  state: "OPEN",
  url: "https://github.com/acme/web/pull/12",
  title: "t",
  isDraft: false,
  checks: "pending",
  headMatches: true,
  aheadOfPr: false,
  headRefOid: "a1",
  ...overrides,
});

const local: GitState = {
  repo: true,
  worktree: false,
  branch: "feature",
  head: "a1",
  changesToken: "clean",
  changedFiles: 0,
  behindBase: 0,
  aheadBase: 0,
  conflicts: false,
};

const TestLayer = GitStatePublisherLive.pipe(
  Layer.provideMerge(makeRuntimeTestLayer()),
  Layer.provide(
    Layer.succeed(GitStateRuntime, {
      local: () => Effect.succeed(local),
      snapshot: (_cwd, options) =>
        Effect.sync(() => {
          const pr = options.remote ? current.badge : options.previous?.pr;
          return pr === undefined ? local : { ...local, pr };
        }),
      watch: () => Stream.never,
      present: () => Effect.succeed(true),
    }),
  ),
  Layer.provideMerge(
    gitPlatformTest({
      pr: Layer.succeed(Pr, {
        status: () => Effect.sync(() => current.badge),
        checks: () => Effect.sync(() => current.runs),
        prime: () => Effect.void,
        seenChecks: () => Effect.succeed(undefined),
        detail: () => Effect.succeed({ available: false }),
      }),
      proc: Layer.succeed(Proc, {
        run: (bin, args) =>
          bin === "git" && args.includes("remote.origin.url")
            ? Effect.succeed({ status: 1, stdout: "", stderr: "", truncated: false })
            : Effect.die("unexpected subprocess"),
      }),
      config: { monitorSettleDelay: Duration.seconds(10) },
    }),
  ),
);

const failed = (name: string): PrCheckRun => ({
  name,
  status: "failing",
  link: `https://github.com/acme/web/actions/runs/111/job/${name.length}`,
  runId: "111",
});

describe("the CI monitor and a failed run finishing", () => {
  it.effect("sends one more message once the run finishes, naming the rerun", () =>
    Effect.gen(function* () {
      const root = "/synthetic/repo";
      const runtimes = yield* ThreadRuntimes;
      const publisher = yield* GitStatePublisher;
      const fake = yield* FakeAgentControl;
      const thread = yield* runtimes.create({
        projectRoot: root,
        checkout: { kind: "main", path: root },
      });
      yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));
      yield* runtimes.updateThread(thread.id, (t) => ({
        ...t,
        boundPr: { repo: "acme/web", number: 12, monitor: true },
      }));
      const messages = Effect.gen(function* () {
        const queued = (yield* runtimes.snapshot).find((s) => s.thread.id === thread.id)?.queue;
        const session = yield* fake.latest(thread.id);
        return [...session.sent, ...session.steered, ...(queued ?? []).map((q) => q.input)]
          .map((input) => input.text)
          .filter((text) => text.startsWith("CI"));
      });
      const show = (pr: PrStatus, runs: ReadonlyArray<PrCheckRun>) =>
        Effect.gen(function* () {
          current.badge = pr;
          current.runs = runs;
          yield* publisher.refresh(root, { remote: true });
        });

      yield* show(badge({ checks: "pending" }), []);
      yield* show(badge({ checks: "failing", failedRunInProgress: true }), [failed("e2e 2/8")]);
      yield* TestClock.adjust("10 seconds");
      yield* waitFor("the failure", messages.pipe(Effect.map((texts) => texts.length === 1)));
      expect((yield* messages)[0]).toContain(CI_RUN_GOING_TEXT);

      yield* show(badge({ checks: "failing", failedRunInProgress: true }), [failed("e2e 2/8")]);
      yield* TestClock.adjust("1 minute");
      expect(yield* messages).toHaveLength(1);

      const done = [failed("e2e 2/8"), failed("qualification")];
      yield* show(badge({ checks: "failing" }), done);
      yield* TestClock.adjust("10 seconds");
      yield* waitFor("the finish", messages.pipe(Effect.map((texts) => texts.length === 2)));
      const finish = (yield* messages)[1] ?? "";
      expect(finish).toMatch(/^CI run finished on #12, failing/);
      expect(finish).toContain("qualification");
      expect(finish).toContain("gh run rerun 111 --failed");

      yield* show(badge({ checks: "failing" }), done);
      yield* show(badge({ checks: "failing" }), done);
      yield* TestClock.adjust("1 minute");
      expect(yield* messages).toHaveLength(2);
    }).pipe(Effect.provide(TestLayer)),
  );
});
