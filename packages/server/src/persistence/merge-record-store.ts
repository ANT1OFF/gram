import * as Effect from "effect/Effect";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import { durableRecord } from "./durable-commit.ts";
import { decideRevoking, reserveRevoking, type StoredThreads } from "./merge-default.ts";
import {
  claimRestoration,
  endMergeExchange,
  type PrMergeDecision,
  releaseUnshownRequest,
  resolveMergeRequest,
  unrecordedFrom,
} from "./pr-merge-decisions.ts";
import type { ThreadStoreShape } from "./thread-store.ts";

/**
 * The store's durable writes of the merge record (`ThreadStoreShape`'s), each in a FULL-sync
 * transaction of its own over the store's SQL and its reads and writes of threads.
 */
export const mergeRecordWrites = (sql: SqlClient.SqlClient, threads: StoredThreads) => {
  const durably = <A>(effect: Effect.Effect<A, SqlError>) =>
    durableRecord(sql, effect).pipe(Effect.mapError(unrecordedFrom));
  const deciding = (decision: PrMergeDecision) =>
    decideRevoking(sql, decision, Date.now(), threads);
  return {
    recordPrMergeDecision: (decision) => durably(deciding(decision)).pipe(Effect.asVoid),
    reserveMergeRequest: (requestId, threadId, stake) =>
      durably(reserveRevoking(sql, requestId, threadId, stake, Date.now(), threads)),
    resolveMergeRequest: (threadId, requestId, decision) =>
      durably(resolveMergeRequest(sql, threadId, requestId, deciding(decision))),
    endMergeExchange: (threadId, exchangeId, decision) =>
      durably(
        endMergeExchange(
          sql,
          threadId,
          exchangeId,
          decision === undefined ? undefined : deciding(decision),
        ),
      ),
    releaseUnshownRequest: (threadId, requestId) =>
      durably(releaseUnshownRequest(sql, threadId, requestId)),
    claimRestoration: (pr) => durably(claimRestoration(sql, pr, Date.now())),
  } satisfies Pick<
    ThreadStoreShape,
    | "recordPrMergeDecision"
    | "reserveMergeRequest"
    | "resolveMergeRequest"
    | "endMergeExchange"
    | "releaseUnshownRequest"
    | "claimRestoration"
  >;
};
