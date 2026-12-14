import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import { HumanReviewNotice, ReviewNotice } from "../babysit.ts";
import { IdleCompactNotice, UserInput } from "../domain.ts";
import {
  FeatureLedgerEntry,
  OrchestrationDigest,
  PendingWake,
  WorkerLedgerEntry,
} from "../orchestration.ts";
import { DigestCondition } from "../wake-conditions.ts";

/** The agent reads the complete wait in UserInput.text. Older hosts can only decode the original
 * condition kinds in the companion digest card. Keep the note and fallback for every wake. */
export const HostDigestWake = Schema.Struct({
  ...PendingWake.fields,
  condition: Schema.optionalKey(DigestCondition),
}).pipe(
  Schema.decodeTo(PendingWake, {
    decode: SchemaGetter.transform((wake) => wake),
    encode: SchemaGetter.transform(({ condition, ...rest }) =>
      Schema.is(DigestCondition)(condition) ? { ...rest, condition } : rest,
    ),
  }),
);
const Worker = Schema.Struct({
  ...WorkerLedgerEntry.fields,
  wakes: Schema.optionalKey(Schema.Array(HostDigestWake)),
});
const Feature = Schema.Struct({ ...FeatureLedgerEntry.fields, workers: Schema.Array(Worker) });
const Digest = Schema.Struct({ ...OrchestrationDigest.fields, features: Schema.Array(Feature) });
export const HostUserInput = Schema.Struct({
  ...UserInput.fields,
  notice: Schema.optionalKey(
    Schema.Union([ReviewNotice, HumanReviewNotice, Digest, IdleCompactNotice]),
  ),
});
