import type { AppToolError, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { bindingOf } from "../git/extra-prs.ts";
import type { PrMergeDecision } from "../persistence/pr-merge-decisions.ts";
import type { ActionRefused } from "../embedding/guard.ts";

type PrRef = { readonly repo: string; readonly number: number };

/** The pull request a gated tool call decides the merge of, and the thread whose binding it is. */
export interface MergeDecisionTarget extends PrRef {
  readonly owner: ThreadId;
}

/**
 * What an accepted `merge_when_ready` or `set_auto_merge` call decided, read from the thread it
 * wrote, if any: a disable `stopped`, an intent with a hold or an `after` list `held`, else `armed`.
 */
export const intentDecision = (
  next: Thread | undefined,
  pr: PrRef,
  enabled: boolean,
  actor: string,
  owner: ThreadId,
): PrMergeDecision => {
  const intent = enabled && next !== undefined ? bindingOf(next, pr)?.mergeWhenReady : undefined;
  return {
    repo: pr.repo,
    number: pr.number,
    kind: !enabled
      ? "stopped"
      : intent?.hold !== undefined || (intent?.after ?? []).length > 0
        ? "held"
        : "armed",
    actor,
    owner,
  };
};

/**
 * What Gram's own approval card ending unapproved decided: a person's rejection is `declined`;
 * a withdrawn or unavailable card, or one whose answer wasn't recorded, is `uncertain`. Any other
 * failure (the tool's own) decides nothing.
 */
export const cardDecision = (
  error: AppToolError,
  target: MergeDecisionTarget,
): PrMergeDecision | undefined => {
  if (error.approvalRequired !== true) return undefined;
  const resolution = error.approvalResolution;
  const declined = resolution?.origin === "user" && resolution.reason === "rejected";
  return {
    repo: target.repo,
    number: target.number,
    kind: declined ? "declined" : "uncertain",
    actor: declined ? "user" : (resolution?.origin ?? "unknown"),
    owner: target.owner,
  };
};

/**
 * What the embedding app's guard refusing a merge decided: its policy or a person on its card
 * `declined` it, unless the decision couldn't be had at all, which is `uncertain`.
 */
export const hostDecision = (
  refused: ActionRefused,
  target: MergeDecisionTarget,
): PrMergeDecision => ({
  repo: target.repo,
  number: target.number,
  kind: refused.undecided === true ? "uncertain" : "declined",
  actor: "host",
  owner: target.owner,
});

/** Records `decided` through `record`, where there is both. */
export const recordIfAny = (
  record: ((decision: PrMergeDecision) => Effect.Effect<void>) | undefined,
  decided: PrMergeDecision | undefined,
): Effect.Effect<void> =>
  decided === undefined || record === undefined ? Effect.void : record(decided);
