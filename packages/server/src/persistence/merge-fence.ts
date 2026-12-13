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
  /** Only a definitive provider rejection, never a timeout or an arbitrary nonzero exit. */
  confirmedFailure: Schema.optionalKey(Schema.Literal(true)),
});
export type PendingMerge = typeof PendingMerge.Type;

/** What a launch of `intent` records of its authorization (`PendingMerge.authorization`). */
export const authorizedBy = (intent: {
  readonly defaultAuthorization?: string | undefined;
}): { readonly authorization?: string } =>
  intent.defaultAuthorization === undefined ? {} : { authorization: intent.defaultAuthorization };

/** One base's durable uncertainty and tips already moved by Gram. No expiry. */
export const MergeFence = Schema.Struct({
  key: Schema.String,
  moved: Schema.Array(Schema.String),
  /** Checks started at or before this explicit reconciliation cannot authorize another merge. */
  verifyAfter: Schema.optionalKey(Schema.Number),
  pending: Schema.optionalKey(PendingMerge),
});
export type MergeFence = typeof MergeFence.Type;
