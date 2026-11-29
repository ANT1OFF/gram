import { describe, expect, it } from "@effect/vitest";
import type { BoundPr, PrStatus, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import { waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  monitoredThread,
  notices,
  observer,
  quiet,
  reset,
  stateWith,
  TestLayer,
  world,
} from "./review-monitor-harness.ts";
import { badge, botThread, HEAD_B, noThreads } from "./review-test-fixtures.ts";
import { Babysit } from "./service.ts";

const LIB = { repo: "acme/lib", number: 5 } as const;

const libBadge = (overrides: Partial<PrStatus> = {}) =>
  badge({ number: 5, url: "https://github.com/acme/lib/pull/5", headRefOid: HEAD_B, ...overrides });

/** Publishes the main PR's badge as it was and `lib` as the followed PR's. */
const publishWith = (threadId: ThreadId, lib: PrStatus) =>
  Effect.gen(function* () {
    world.state = { ...stateWith(badge()), extraPrs: [lib] };
    const thread = yield* (yield* ThreadStore).getThread(threadId);
    yield* (yield* observer).onState(thread, world.state);
  });

describe("the review monitor on a followed PR", () => {
  it.effect("delivers the followed PR's round on its own, leaving the main PR's monitor be", () =>
    Effect.gen(function* () {
      reset();
      const id = yield* monitoredThread;
      const store = yield* ThreadStore;
      yield* (yield* ThreadRuntimes).updateThread(id, (t) => ({
        ...t,
        extraPrs: [{ ...LIB, monitor: false }],
      }));
      const main = (yield* store.getThread(id)).boundPr;
      const bound = yield* (yield* Babysit).setReviewMonitor(id, true, LIB);
      expect(bound).toEqual({ ...LIB, monitor: false, reviewMonitor: true });
      expect((yield* store.getThread(id)).boundPr).toEqual(main);

      world.review = { available: true, threads: [botThread("PRRT_9", "blocker")] };
      yield* publishWith(id, libBadge());
      // A round of the main PR's number in the followed PR's repo, or of its number without a
      // repo, is neither PR's.
      for (const stray of [{ number: 12, repo: "acme/lib" }, { number: 5 }])
        yield* (yield* observer).onRound(id, { ...stray, reviewId: "PRR_8", counts: noThreads });
      yield* TestClock.adjust("5 minutes");
      yield* quiet;
      expect(yield* notices(id)).toEqual([]);

      yield* (yield* observer).onRound(id, {
        number: 5,
        repo: "acme/lib",
        reviewId: "PRR_9",
        counts: noThreads,
      });
      yield* TestClock.adjust("30 seconds");
      const delivered = yield* waitFor(
        "the followed PR's notice",
        notices(id).pipe(Effect.map((n) => n.length > 0 && n)),
      );
      expect(delivered).toMatchObject([
        {
          number: 5,
          repo: "acme/lib",
          headRefOid: HEAD_B,
          round: 1,
          blockers: [{ reviewThreadId: "PRRT_9" }],
        },
      ]);
      expect((yield* store.getThread(id)).boundPr).toMatchObject({ ...main, reviewMonitor: true });

      // The main PR's own round still goes to its own monitor.
      yield* (yield* observer).onRound(id, { number: 12, reviewId: "PRR_10", counts: noThreads });
      yield* TestClock.adjust("30 seconds");
      const both = yield* waitFor(
        "the main PR's notice",
        notices(id).pipe(Effect.map((n) => n.length > 1 && n)),
      );
      expect(both.map((notice) => [notice.repo, notice.number])).toEqual([
        ["acme/lib", 5],
        [undefined, 12],
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  const held: BoundPr = {
    repo: "acme/web",
    number: 12,
    monitor: true,
    mergeWhenReady: {
      method: "squash",
      allowedBy: "user",
      approved: { head: "a".repeat(40), baseRef: "main", fork: false },
      hold: "after the release",
      heldBy: "orchestrator",
      after: [{ repo: "acme/lib", number: 5 }],
      setAt: 1,
    },
  };

  it.effect("binds the branch's PR as main with its followed binding whole, hold and all", () =>
    Effect.gen(function* () {
      reset();
      const id = yield* monitoredThread;
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      const followOnly = (t: Thread): Thread => {
        const { boundPr: _, ...rest } = t;
        return { ...rest, extraPrs: [held] };
      };
      // The worker dropped its unrelated main PR; its branch's PR is one its orchestrator holds.
      yield* runtimes.updateThread(id, followOnly);
      yield* (yield* Babysit).setReviewMonitor(id, true);
      const reviewed = yield* store.getThread(id);
      expect(reviewed.boundPr).toEqual({ ...held, reviewMonitor: true });
      expect(reviewed.extraPrs).toBeUndefined();
      // Babysit binds it too, and keeps the orchestrator's hold where it was.
      yield* runtimes.updateThread(id, followOnly);
      yield* (yield* Babysit).setEnabled(id, true);
      expect((yield* store.getThread(id)).boundPr?.mergeWhenReady).toEqual(held.mergeWhenReady);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("won't bind as main a PR another thread follows with a merge armed", () =>
    Effect.gen(function* () {
      reset();
      const follower = yield* monitoredThread;
      const id = yield* monitoredThread;
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      yield* runtimes.updateThread(follower, (t) => {
        const { boundPr: _, ...rest } = t;
        return { ...rest, extraPrs: [held] };
      });
      yield* runtimes.updateThread(id, (t) => {
        const { boundPr: _, ...rest } = t;
        return rest;
      });
      const refused = yield* (yield* Babysit).setReviewMonitor(id, true).pipe(Effect.flip);
      expect(refused.message).toContain("is set to merge from");
      expect((yield* store.getThread(id)).boundPr).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
