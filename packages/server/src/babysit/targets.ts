import {
  effectiveCheckout,
  isLocalHost,
  reviewBotsOf,
  type BoundPr,
  type PrReview,
  type PrStatus,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import { Pr, repoFromPrUrl } from "@gram/git";
import * as Effect from "effect/Effect";
import { asBackground } from "../github/budget.ts";
import { bindingOf, isBadgeOf, isMainPr, type PrRef } from "../git/extra-prs.ts";
import { MachineBranchPr } from "../git/machine-branch-pr.ts";
import { GitStatePublisher } from "../git/publisher.ts";
import { PrReviews } from "../git/review.ts";
import { ThreadStore } from "../persistence/thread-store.ts";

/** A thread's pull request: the bound one, else the branch's badge. */
export interface PrTarget {
  readonly thread: Thread;
  readonly bound: BoundPr;
  readonly cwd: string;
  /** The published badge, when it is this PR's. */
  readonly badge: PrStatus | undefined;
}

/** How the review monitor finds the PR it works on and reads its reviews. */
export const makeTargets = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const publisher = yield* GitStatePublisher;
  const machineBranchPr = yield* MachineBranchPr;
  const pr = yield* Pr;
  const reviews = yield* PrReviews;

  const target = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId);
      if (thread.role === "orchestrator") return undefined;
      const cwd = effectiveCheckout(thread).path;
      const published = yield* publisher.badgeFor(thread);
      const repo =
        thread.boundPr?.repo ??
        (published === undefined ? undefined : repoFromPrUrl(published.url));
      const number = thread.boundPr?.number ?? published?.number;
      if (repo === undefined || number === undefined) return undefined;
      return {
        thread,
        bound: thread.boundPr ??
          bindingOf(thread, { repo, number }) ?? { repo, number, monitor: false },
        cwd,
        badge:
          published !== undefined && isBadgeOf(published, { repo, number }) ? published : undefined,
      } satisfies PrTarget;
    });

  const extraTarget = (threadId: ThreadId, extra: PrRef) =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId);
      const bound = isMainPr(thread, extra) ? undefined : bindingOf(thread, extra);
      if (thread.role === "orchestrator" || bound === undefined) return undefined;
      const badges = yield* publisher.extraBadgesFor(thread);
      return {
        thread,
        bound,
        cwd: effectiveCheckout(thread).path,
        badge: badges.find((badge) => isBadgeOf(badge, bound)),
      } satisfies PrTarget;
    });

  const onMachine = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId);
      const checkout = effectiveCheckout(thread);
      if (thread.role === "orchestrator" || isLocalHost(checkout) || thread.boundPr !== undefined)
        return undefined;
      const badge = yield* machineBranchPr.pr(thread);
      const repo = badge === undefined ? undefined : repoFromPrUrl(badge.url);
      if (badge === undefined || repo === undefined) return undefined;
      return {
        thread,
        bound: { repo, number: badge.number, monitor: false },
        cwd: checkout.path,
        badge,
      } satisfies PrTarget;
    });

  const readReviews = (found: PrTarget) =>
    pr
      .status(found.cwd, { repo: found.bound.repo, number: found.bound.number, reviews: true })
      .pipe(
        Effect.map((badge) =>
          badge !== undefined && isBadgeOf(badge, found.bound) ? badge : found.badge,
        ),
        Effect.orElseSucceed(() => found.badge),
      );

  const fetchReview = (cwd: string, bound: BoundPr) =>
    Effect.gen(function* () {
      const bots = reviewBotsOf(yield* store.getSettings);
      const review = yield* reviews.fetch(cwd, bound.repo, bound.number, bots);
      return review.available ? review : undefined;
    }).pipe(
      Effect.orElseSucceed((): PrReview | undefined => undefined),
      asBackground,
    );

  return { target, extraTarget, onMachine, readReviews, fetchReview };
});
