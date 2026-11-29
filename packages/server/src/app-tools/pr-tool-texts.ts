import type { MergeIntent, Thread } from "@gram/contracts";
import { prName } from "../git/merge-when-ready.ts";

/** What a merge approval covers, in the words its card and result use. */
export const approvalScopeText = (scope: NonNullable<MergeIntent["approved"]>) =>
  scope.fork
    ? `from a fork${scope.headRepo === undefined ? "" : ` (${scope.headRepo})`}, its head ${scope.head.slice(0, 7)} exactly, into ${scope.baseRef}; a new push to the fork asks again`
    : `from a branch in the repository itself, at ${scope.head.slice(0, 7)} now, into ${scope.baseRef}`;

/** Why a worker can't change a merge its orchestrator holds. */
export const heldMessage = (intent: MergeIntent) =>
  `Your orchestrator holds this pull request's merge (${[
    ...(intent.after ?? []).map((pr) => `after ${pr.repo}#${pr.number}`),
    ...(intent.hold === undefined ? [] : [intent.hold]),
  ].join("; ")}); only it can lift the hold.`;

/** Why Gram doesn't merge while Watch PR is on: the user merges then. */
export const watchingMergeRefusal = (thread: Thread): string => {
  const pr = thread.boundPr === undefined ? "this pull request" : prName(thread.boundPr);
  return `Watch PR is on for ${pr}: while it watches the review, the user merges. Turn Watch PR off to let Gram merge it, or ask the user to merge it.`;
};

/** Why a PR another thread is merging right now can't be bound here. */
export const reservedRefusal = (pr: { readonly repo: string; readonly number: number }) =>
  `${pr.repo}#${pr.number} is being merged by another thread right now, so it can't become this thread's pull request, and this thread's bindings were left as they were. Check it with pr_status once that merge settles, and bind it again if it is still open.`;
