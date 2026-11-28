import { describe, expect, it } from "@effect/vitest";
import { CI_RUN_GOING_TEXT, type PrCheckRun } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { waitFor } from "../runtime/test-harness.ts";
import {
  babysitOf,
  inputs,
  monitoredThread,
  notices,
  publish,
  quiet,
  reset,
  TestLayer,
  world,
} from "./review-monitor-harness.ts";
import { badge } from "./review-test-fixtures.ts";
import { Babysit } from "./service.ts";

const RUN = "https://github.com/acme/web/actions/runs/111/job";

const e2e: PrCheckRun = { name: "e2e 2/8", status: "failing", link: `${RUN}/5`, runId: "111" };
const qualification: PrCheckRun = {
  name: "qualification",
  status: "failing",
  link: `${RUN}/9`,
  runId: "111",
};

/** A shard failed while the rest of its run, macOS jobs and the summary job, still runs. */
const failingWhileRunning = badge({
  checks: "failing",
  requiredChecks: "failing",
  failedRunInProgress: true,
});

/** The same run, completed: every job done, two of them failed. */
const failedRunDone = badge({ checks: "failing", requiredChecks: "failing" });

describe("a failed run finishing", () => {
  it.effect("wakes the review monitor once more, when its failed jobs can be rerun", () =>
    Effect.gen(function* () {
      reset();
      const id = yield* monitoredThread;
      yield* publish(id, badge({ checks: "pending", requiredChecks: "pending" }));
      world.checkRuns = [e2e];
      yield* publish(id, failingWhileRunning);
      yield* TestClock.adjust("30 seconds");
      const first = yield* waitFor(
        "the failure's notice",
        notices(id).pipe(Effect.map((n) => n.length === 1 && n)),
      );
      expect(first).toMatchObject([{ ciFailed: ["e2e 2/8"], ciRun: "running" }]);
      expect((yield* inputs(id))[0]?.text).toContain(CI_RUN_GOING_TEXT);

      // The run goes on: nothing new to say.
      yield* publish(id, failingWhileRunning);
      yield* TestClock.adjust("2 minutes");
      yield* quiet;
      expect(yield* notices(id)).toHaveLength(1);

      world.checkRuns = [e2e, qualification];
      yield* publish(id, failedRunDone);
      yield* TestClock.adjust("30 seconds");
      const both = yield* waitFor(
        "the run's finish notice",
        notices(id).pipe(Effect.map((n) => n.length === 2 && n)),
      );
      expect(both[1]).toMatchObject({
        ciFailed: ["e2e 2/8", "qualification"],
        ciRun: "finished",
        ciRerunRuns: ["111"],
      });
      expect((yield* inputs(id))[1]?.text).toContain("gh run rerun 111 --failed");
      // The finished run's checks were read again, not taken from the read made while it ran.
      expect(new Set(world.checksAsked.map(([, , stamp]) => stamp)).size).toBe(2);

      // Exactly one finish wake, however often the finished run is seen again.
      yield* publish(id, failedRunDone);
      yield* publish(id, failedRunDone);
      yield* TestClock.adjust("2 minutes");
      yield* quiet;
      expect(yield* notices(id)).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("remembers a failed run still going across a restart", () =>
    Effect.gen(function* () {
      reset();
      const id = yield* monitoredThread;
      yield* publish(id, badge({ checks: "pending", requiredChecks: "pending" }));
      world.checkRuns = [e2e];
      yield* publish(id, failingWhileRunning);
      yield* TestClock.adjust("30 seconds");
      yield* waitFor("the failure's notice", notices(id).pipe(Effect.map((n) => n.length === 1)));
      yield* waitFor(
        "the kept mark",
        (yield* Babysit)
          .target(id)
          .pipe(Effect.map((found) => found?.thread.boundPr?.seen?.checksRunning === true)),
      );
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("while babysitting, reruns a first failure only once its run has finished", () =>
    Effect.gen(function* () {
      reset();
      const id = yield* monitoredThread;
      yield* (yield* Babysit).setEnabled(id, true);
      yield* publish(id, badge({ checks: "pending", requiredChecks: "pending" }));
      world.checkRuns = [e2e];
      yield* publish(id, failingWhileRunning);
      yield* TestClock.adjust("2 minutes");
      yield* quiet;
      // GitHub refuses a rerun while the run is going, so it isn't spent on one.
      expect(world.calls).toEqual([]);
      expect(yield* babysitOf(id)).toMatchObject({ rerunChecks: {} });

      yield* publish(id, failedRunDone);
      yield* TestClock.adjust("30 seconds");
      yield* waitFor(
        "the flake rerun",
        Effect.sync(() => world.calls.includes("rerun acme/web 111")),
      );
      expect(yield* notices(id)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
