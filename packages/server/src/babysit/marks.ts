import type { BoundPr, MonitorMark, PrStatus, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { markOf, withMonitorMark } from "../git/extra-prs.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import type { MonitorSnapshot } from "./rules.ts";

/** Writes the review monitor's mark on `bound`, main or extra, only when it says something new. */
export const makeMarkWriter = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  return (
    threadId: ThreadId,
    bound: BoundPr,
    next: (mark: MonitorMark | undefined) => MonitorMark,
  ) =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId).pipe(Effect.option);
      if (Option.isNone(thread)) return;
      if (withMonitorMark(thread.value, bound, next(markOf(thread.value, bound))) === thread.value)
        return;
      yield* runtimes
        .updateThread(threadId, (t) => withMonitorMark(t, bound, next(markOf(t, bound))))
        .pipe(Effect.ignore);
    });
});

/**
 * The mark the review monitor keeps of what it saw (`current` on `badge`), from the last one:
 * a review round counts as seen once told or once the reviews were first read, and `people` says
 * which people's reviews the thread was told of.
 */
export const snapshotMark =
  (
    badge: PrStatus,
    current: MonitorSnapshot,
    told: boolean,
    people: (kept: ReadonlyArray<string> | undefined) => ReadonlyArray<string> | undefined,
  ) =>
  (mark: MonitorMark | undefined): MonitorMark => {
    const read = badge.reviewUnread !== true;
    const reviewId =
      (told || mark?.reviewsRead !== true) && read && badge.review?.roundInFlight !== true
        ? badge.review?.latestReviewId
        : mark?.reviewId;
    const humanReviews = people(mark?.humanReviews);
    return {
      ...(mark?.ci === undefined ? {} : { ci: mark.ci }),
      ...(current.head === undefined ? {} : { head: current.head }),
      checks: current.checks,
      ...(current.running === true ? { checksRunning: true as const } : {}),
      ...(current.verdict === undefined ? {} : { verdict: current.verdict }),
      ...(current.mergeState === undefined ? {} : { mergeState: current.mergeState }),
      ...(reviewId === undefined ? {} : { reviewId }),
      ...(mark?.reviewsRead === true || (read && badge.review?.roundInFlight !== true)
        ? { reviewsRead: true }
        : {}),
      ...(humanReviews === undefined ? {} : { humanReviews }),
      ...(mark?.comments === undefined ? {} : { comments: mark.comments }),
      ...(mark?.commentsFloor === undefined ? {} : { commentsFloor: mark.commentsFloor }),
      ...(mark?.commentWakes === undefined ? {} : { commentWakes: mark.commentWakes }),
    };
  };
