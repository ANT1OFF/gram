import { ThreadId } from "@gram/contracts";
import * as Schema from "effect/Schema";

/** Written before the external merge, independently of a thread or intent's lifetime. */
export const PendingMerge = Schema.Struct({
  pr: Schema.Struct({ repo: Schema.String, number: Schema.Number }),
  threadId: ThreadId,
  head: Schema.String,
  /**
   * The PR's head branch, as GitHub named it at the reservation: a thread brought back from the
   * archive while the launch is outstanding must not come back holding it. Absent in older records.
   */
  branch: Schema.optionalKey(Schema.String),
  tip: Schema.optionalKey(Schema.String),
  at: Schema.Number,
  /**
   * The default authorization the launch went under (`MergeIntent.defaultAuthorization`); absent
   * for a manual intent's launch, which its last check then requires.
   */
  authorization: Schema.optionalKey(Schema.String),
  /**
   * When the intent the launch went under was set (`MergeIntent.setAt`): once that intent is
   * dropped or replaced the launch is stale, whatever else contends for it. Absent in older records.
   */
  setAt: Schema.optionalKey(Schema.Number),
  /**
   * Refused in GitHub's words for what comes before any merge (`refusalOf`), never a timeout or an
   * arbitrary nonzero exit. It counts only while the pull request is still open at `head`.
   */
  confirmedFailure: Schema.optionalKey(Schema.Literal(true)),
  /** The host's route said that it sent GitHub no merge at all. */
  neverSent: Schema.optionalKey(Schema.Literal(true)),
  /** Since when the merge had waited for a person's approval as it was tried. */
  waitingSince: Schema.optionalKey(Schema.Number),
  /** An earlier try of it may have gone through, so no refusal of a later one frees the base. */
  triedBefore: Schema.optionalKey(Schema.Literal(true)),
});
export type PendingMerge = typeof PendingMerge.Type;

/** What a launch of `intent` records of it: when it was set and the default authorization it has. */
export const launchedUnder = (intent: {
  readonly setAt: number;
  readonly defaultAuthorization?: string | undefined;
}): { readonly setAt: number; readonly authorization?: string } =>
  intent.defaultAuthorization === undefined
    ? { setAt: intent.setAt }
    : { setAt: intent.setAt, authorization: intent.defaultAuthorization };

/** One base's durable uncertainty and tips already moved by Gram. No expiry. */
export const MergeFence = Schema.Struct({
  key: Schema.String,
  moved: Schema.Array(Schema.String),
  /** Checks started at or before this explicit reconciliation cannot authorize another merge. */
  verifyAfter: Schema.optionalKey(Schema.Number),
  pending: Schema.optionalKey(PendingMerge),
});
export type MergeFence = typeof MergeFence.Type;
