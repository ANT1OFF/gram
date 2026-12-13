import type { MergeIntent, Thread } from "@gram/contracts";
import { prHead, Proc } from "@gram/git";
import * as Effect from "effect/Effect";

import { isBadgeOf } from "../git/extra-prs.ts";
import type { GitStatePublisher } from "../git/publisher.ts";
import { endedPrText } from "../git/worker-pr.ts";
import { ghFolderOf } from "../fs/folders.ts";

type PrRef = { readonly repo: string; readonly number: number };

/** Whether `pr` merged or closed, by the thread's badges; `undefined` while open or unknown. */
export const endedState = (publisher: GitStatePublisher["Service"], thread: Thread, pr: PrRef) =>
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

/** Why there is nothing to merge, when `pr` already merged or closed. */
export const endedFromBadges = (
  publisher: GitStatePublisher["Service"],
  thread: Thread,
  pr: PrRef,
) =>
  endedState(publisher, thread, pr).pipe(
    Effect.map((state) =>
      state === undefined ? undefined : endedPrText(pr.repo, pr.number, state),
    ),
  );

/** `pr` as GitHub describes it now, from the thread's checkout; `undefined` when unreadable. */
export const liveHead = (proc: Proc["Service"], thread: Thread, pr: PrRef) =>
  Effect.gen(function* () {
    const cwd = yield* ghFolderOf(thread.checkout);
    return yield* prHead(cwd, pr.number, pr.repo).pipe(Effect.provideService(Proc, proc));
  }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));

/** The head and base an approval of `pr` covers, read from GitHub; `undefined` when unreadable. */
export const approvalScope = (proc: Proc["Service"], thread: Thread, pr: PrRef) =>
  Effect.gen(function* () {
    const head = yield* liveHead(proc, thread, pr);
    if (
      head === undefined ||
      head.headRefOid === undefined ||
      head.baseRef === undefined ||
      head.repo.toLowerCase() !== pr.repo.toLowerCase()
    )
      return undefined;
    return {
      head: head.headRefOid,
      baseRef: head.baseRef,
      fork: head.fork,
      ...(head.headRepo === undefined ? {} : { headRepo: head.headRepo }),
    } satisfies NonNullable<MergeIntent["approved"]>;
  }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));
