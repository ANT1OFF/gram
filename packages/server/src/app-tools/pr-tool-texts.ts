import { AppToolError, type MergeIntent, type Thread, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { bindingOf, type PrRef } from "../git/extra-prs.ts";
import { prName } from "../git/merge-when-ready.ts";

export const mergingAvailability =
  (mergeUnavailable: string | undefined) => (tool: string, enabled: boolean) =>
    mergeUnavailable === undefined || !enabled
      ? Effect.void
      : Effect.fail(
          new AppToolError({
            tool,
            message: `Merging isn't available here (${mergeUnavailable}). Leave the pull request open and say it is ready: a person merges it.`,
          }),
        );

/** Refuses `set_auto_merge` on a thread in babysit mode, where the user merges. */
export const refuseInBabysit = (thread: Thread) =>
  thread.babysit === undefined
    ? Effect.void
    : Effect.fail(
        new AppToolError({
          tool: "set_auto_merge",
          message: "Auto-merge isn't allowed in babysit mode; the user merges.",
        }),
      );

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

/** Refuses a worker's own call on a merge intent its orchestrator holds. */
export const refuseOverHold = (
  tool: string,
  caller: ThreadId,
  thread: Thread,
  pr: PrRef | undefined = thread.boundPr,
) => {
  const intent = pr === undefined ? undefined : bindingOf(thread, pr)?.mergeWhenReady;
  return intent?.heldBy === "orchestrator" && caller === thread.id
    ? Effect.fail(new AppToolError({ tool, message: heldMessage(intent) }))
    : Effect.void;
};

/**
 * Refuses GitHub's auto-merge on a worker its orchestrator held at spawn (`holdMerge`): that hold
 * covers every merge of its pull requests, and only `merge_when_ready` carries it.
 */
export const refuseOverSpawnHold = (tool: string, thread: Thread) => {
  const held = thread.spawnedBy?.mergeHold;
  return held === undefined
    ? Effect.void
    : Effect.fail(
        new AppToolError({
          tool,
          message: `This worker's orchestrator held its merges from the start ("${held.reason}"), and ${tool} would merge past that hold. Let merge_when_ready merge it once the orchestrator releases the hold.`,
        }),
      );
};

/** Why Gram doesn't merge while Watch PR is on: the user merges then. */
export const watchingMergeRefusal = (thread: Thread): string => {
  const pr = thread.boundPr === undefined ? "this pull request" : prName(thread.boundPr);
  return `Watch PR is on for ${pr}: while it watches the review, the user merges. Turn Watch PR off to let Gram merge it, or ask the user to merge it.`;
};

/** Why a PR another thread is merging right now can't be bound here. */
export const reservedRefusal = (pr: { readonly repo: string; readonly number: number }) =>
  `${pr.repo}#${pr.number} is being merged by another thread right now, so it can't become this thread's pull request, and this thread's bindings were left as they were. Check it with pr_status once that merge settles, and bind it again if it is still open.`;
