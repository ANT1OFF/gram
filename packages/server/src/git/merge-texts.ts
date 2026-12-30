import type { BoundPr, MergeIntent } from "@gram/contracts";

import type { PendingMerge } from "../persistence/merge-fence.ts";
import { prName } from "./check-texts.ts";
import type { LocalCheck } from "./local-checks.ts";

/** What the thread is told once Gram merged its PR. */
export const mergedText = (
  bound: BoundPr,
  intent: MergeIntent,
  head: string,
  localCheck?: LocalCheck,
  gateNotice?: string,
) =>
  `Gram merged ${prName(bound)} (${intent.method}) at ${head.slice(0, 7)}: the workspace merge review policy was satisfied, ${
    localCheck === undefined
      ? "the required checks were green"
      : `Gram's own full check passed on this head merged onto ${localCheck.base.slice(0, 7)} (${localCheck.host}, ${new Date(localCheck.finishedAt ?? 0).toISOString()})`
  } and GitHub allowed the merge.${gateNotice === undefined ? "" : ` Local gate OFF: ${gateNotice}.`}`;

/** What the thread is told when `gh pr merge` succeeded but GitHub doesn't show the PR merged. */
export const notYetMergedText = (bound: Pick<BoundPr, "repo" | "number">, head: string) =>
  `GitHub took the merge of ${prName(bound)} at ${head.slice(0, 7)} but doesn't show it merged yet; check the PR before counting it merged.`;

/** What the thread is told of a merge that has been waiting a while; it keeps asking. */
export const waitingText = (bound: Pick<BoundPr, "repo" | "number">, why: string) =>
  `merge_when_ready hasn't merged ${prName(bound)} yet and keeps checking: ${why}.`;

export const uncertaintyText = (pending: PendingMerge) =>
  `merge outcome for ${prName(pending.pr)} at ${pending.head.slice(0, 7)} isn't known; its base is fenced across restarts. Inspect the PR on GitHub. Automatic reconciliation requires that head merged, or a confirmed rejection with it still open. For a terminal PR at another head, the user or owning orchestrator must explicitly call resolve_merge_fence with pr=${prName(pending.pr)}; Gram re-reads GitHub, retires old passes and verifies the base`;

/** How `refusedText` starts. A fence from before Gram kept why is read back from it. */
export const refusedAt = (bound: Pick<BoundPr, "repo" | "number">, head: string) =>
  `merge_when_ready couldn't merge ${prName(bound)} at ${head.slice(0, 7)}: `;

/** Why an armed merge waits that a person was asked to approve. */
export const APPROVAL_WAIT =
  "a person has been asked to approve this merge, and it goes through by itself once they have";

/** What the thread is told, once, of a merge that waits for a person's approval. */
export const approvalWaitText = (bound: Pick<BoundPr, "repo" | "number">) =>
  `merge_when_ready on ${prName(bound)} stays armed: ${APPROVAL_WAIT}. Nothing was merged, and there is nothing to try again.`;

/** Why a merge nobody approved in time is given up. */
export const NOT_APPROVED = "nobody approved it within a day";

/** What the thread is told when GitHub refused the merge; it is tried again on a new head. */
export const refusedText = (bound: BoundPr, head: string, why: string) =>
  `${refusedAt(bound, head)}${why.split("\n")[0]!.slice(0, 300)}. It tries again once the head moves; call merge_when_ready again to retry this head.`;

/** Why a merge launch held the PR at its fresh read, and asks again. */
export const launchHeldText = (
  launched:
    | { readonly lagging: string }
    | { readonly unread: string }
    | { readonly blocked: string }
    | { readonly unsettled: Pick<BoundPr, "repo" | "number"> },
  baseRef: string | undefined,
): string =>
  "lagging" in launched
    ? `GitHub still reads ${launched.lagging.slice(0, 7)} as the tip of ${baseRef ?? "its base"}, which a merge by Gram moved on from`
    : "unread" in launched
      ? launched.unread
      : "blocked" in launched
        ? `the launch's fresh read of GitHub holds it: ${launched.blocked}`
        : `whether ${prName(launched.unsettled)} merged isn't known yet, and that decides the base`;
