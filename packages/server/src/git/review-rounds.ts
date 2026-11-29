import type { BoundPr, GitState, PrStatus, ReviewRound, Thread, ThreadId } from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import { isBadgeOf, type PrRef } from "./extra-prs.ts";

const roundKey = (threadId: ThreadId, extra: PrRef | undefined) =>
  extra === undefined ? threadId : `${threadId}|${extra.repo.toLowerCase()}#${extra.number}`;

/**
 * Bot review rounds of the PRs a thread follows, each published once after a quiet window: its
 * main PR's always, and those of the PRs it follows beside it that have their review monitor on,
 * which carry their repo. `published` is the publisher's last state of each thread.
 */
export const makeReviewRounds = (options: {
  readonly published: ReadonlyMap<ThreadId, GitState>;
  readonly debounce: Duration.Duration;
  readonly publish: (threadId: ThreadId, round: ReviewRound) => Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const rounds = new Map<string, { readonly url: string; readonly reviewId: string }>();
    const pendingRounds = new Map<string, string>();
    const roundTimers = yield* FiberMap.make<string>();

    const publishRound = (threadId: ThreadId, extra: PrRef | undefined, reviewId: string) =>
      Effect.gen(function* () {
        const state = options.published.get(threadId);
        const badge =
          extra === undefined ? state?.pr : state?.extraPrs?.find((each) => isBadgeOf(each, extra));
        const review = badge?.review;
        if (badge === undefined || review === undefined) return;
        if (review.roundInFlight || review.latestReviewId !== reviewId) return;
        pendingRounds.delete(roundKey(threadId, extra));
        yield* options.publish(threadId, {
          number: badge.number,
          ...(extra === undefined ? {} : { repo: extra.repo }),
          reviewId,
          ...(review.latestVerdict === undefined ? {} : { verdict: review.latestVerdict }),
          ...(review.verdictOnHead === undefined ? {} : { verdictOnHead: review.verdictOnHead }),
          counts: review.threads,
        });
      });

    const detectOne = (
      thread: Thread,
      badge: PrStatus | undefined,
      bound: BoundPr | undefined,
      extra: PrRef | undefined,
    ) =>
      Effect.gen(function* () {
        const review = badge?.review;
        const reviewId = review?.latestReviewId;
        if (badge === undefined || review === undefined || reviewId === undefined) return;
        if (review.roundInFlight) return;
        const url = badge.url.toLowerCase();
        const seen = bound?.seen;
        const kept =
          seen !== undefined &&
          (seen.reviewId !== undefined || seen.reviewsRead === true) &&
          bound !== undefined &&
          isBadgeOf(badge, bound)
            ? { url, reviewId: seen.reviewId ?? "" }
            : undefined;
        const key = roundKey(thread.id, extra);
        const previous = rounds.get(key) ?? kept;
        rounds.set(key, { url, reviewId });
        const isNew =
          previous !== undefined && previous.url === url && previous.reviewId !== reviewId;
        if (!isNew && pendingRounds.get(key) !== reviewId) return;
        pendingRounds.set(key, reviewId);
        yield* FiberMap.run(
          roundTimers,
          key,
          Effect.sleep(options.debounce).pipe(
            Effect.andThen(publishRound(thread.id, extra, reviewId)),
          ),
        );
      });

    const detect = (thread: Thread, state: GitState) =>
      Effect.gen(function* () {
        yield* detectOne(thread, state.pr, thread.boundPr, undefined);
        const watched = new Set<string>();
        for (const extra of thread.extraPrs ?? []) {
          if (extra.reviewMonitor !== true) continue;
          watched.add(roundKey(thread.id, extra));
          const badge = state.extraPrs?.find((each) => isBadgeOf(each, extra));
          yield* detectOne(thread, badge, extra, extra);
        }
        for (const key of [...rounds.keys(), ...pendingRounds.keys()])
          if (key.startsWith(`${thread.id}|`) && !watched.has(key)) yield* forgetKey(key);
      });

    const forgetKey = (key: string) =>
      Effect.suspend(() => {
        rounds.delete(key);
        pendingRounds.delete(key);
        return FiberMap.remove(roundTimers, key);
      });

    const forget = (threadId: ThreadId) =>
      Effect.forEach(
        [...new Set([...rounds.keys(), ...pendingRounds.keys(), threadId])].filter(
          (key) => key === threadId || key.startsWith(`${threadId}|`),
        ),
        forgetKey,
        { discard: true },
      );

    return { detect, forget };
  });
