import type { Thread, ThreadId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { isBadgeOf } from "../git/extra-prs.ts";
import type { GitStatePublisherShape } from "../git/publisher.ts";
import { endedPrText } from "../git/worker-pr.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { prName } from "../git/merge-when-ready.ts";

/**
 * How often a waiting merge card reads its PR's badge, to be withdrawn once the PR has merged or
 * closed: an in-memory read of what the badge sweep last saw, which costs no GitHub call.
 */
export const MERGE_CARD_ENDED_POLL = Duration.seconds(15);

/**
 * Whether a pull request merged or closed, from the badges `publisher` holds for a thread: its
 * text for the agent (`endedFromBadges`), and a merge card's poll that ends when it has
 * (`mergeCardEnded`).
 */
export const endedChecks = (
  publisher: Pick<GitStatePublisherShape, "badgeFor" | "extraBadgesFor">,
  store: Pick<ThreadStoreShape, "getThread">,
) => {
  const endedState = (thread: Thread, pr: { readonly repo: string; readonly number: number }) =>
    Effect.gen(function* () {
      const badges = [
        yield* publisher.badgeFor(thread),
        ...(yield* publisher.extraBadgesFor(thread)),
      ];
      const badge = badges.find((each) => each !== undefined && isBadgeOf(each, pr));
      return badge?.state === "MERGED"
        ? ("merged" as const)
        : badge?.state === "CLOSED"
          ? ("closed" as const)
          : undefined;
    }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));

  const endedFromBadges = (
    thread: Thread,
    pr: { readonly repo: string; readonly number: number },
  ) =>
    endedState(thread, pr).pipe(
      Effect.map((state) =>
        state === undefined ? undefined : endedPrText(pr.repo, pr.number, state),
      ),
    );

  const mergeCardEnded = (
    threadId: ThreadId,
    pr: { readonly repo: string; readonly number: number },
  ) =>
    Effect.gen(function* () {
      for (;;) {
        yield* Effect.sleep(MERGE_CARD_ENDED_POLL);
        const latest = yield* store.getThread(threadId).pipe(Effect.orElseSucceed(() => undefined));
        const state = latest === undefined ? undefined : yield* endedState(latest, pr);
        if (state !== undefined)
          return `${prName(pr)} ${state} while the user was being asked, so there is nothing to merge: the card was withdrawn. Check it with pr_status.`;
      }
    });
  return { endedFromBadges, mergeCardEnded };
};
