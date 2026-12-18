import { activePeriod } from "./default-period.ts";
import { collision, receiptFor, reserveDefaultExchange } from "./default-attempt.ts";

import type { CreatedPr } from "@gram/git";
import {
  createdInClone,
  creationScope,
  insertCreation,
  type CreationScope,
} from "./pr-creations.ts";
import { clearBootRequests } from "./merge-cutover.ts";
import {
  mergesWhenReadyByDefault,
  claimsPr,
  samePr,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Schema from "effect/Schema";
import { MergeFence, type PendingMerge } from "./merge-fence.ts";
import { isMainPr } from "../git/extra-prs.ts";
import * as Effect from "effect/Effect";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import { durableRecord, durableCommit } from "./durable-commit.ts";
import {
  launchStillAllowed,
  decideRevoking,
  reserveRevoking,
  type StoredThreads,
} from "./merge-default.ts";
import {
  readPrMergeDecision,
  armDefaultDecision,
  claimRestoration,
  MergeDecisionUnrecorded,
  endMergeExchange,
  type PrMergeDecision,
  releaseUnshownRequest,
  resolveMergeRequest,
  unrecordedFrom,
} from "./pr-merge-decisions.ts";
import type { ThreadStoreShape, ThreadUpdateContext } from "./thread-store.ts";

/**
 * The store's durable writes of the merge record (`ThreadStoreShape`'s), each in a FULL-sync
 * transaction of its own over the store's SQL and its reads and writes of threads.
 */
export const mergeRecordWrites = (
  sql: SqlClient.SqlClient,
  holderScope: {
    acquire: Effect.Effect<string, MergeDecisionUnrecorded>;
    gone: (id: string) => boolean;
  },
  threads: StoredThreads,
  readThreadAuthority: (
    thread: Thread,
    caller: ThreadId,
  ) => Effect.Effect<ThreadUpdateContext, SqlError>,
  claims: Effect.Effect<Effect.Success<ThreadStoreShape["listThreadsForClaims"]>, SqlError>,
  otherThreadBindsPr: (id: ThreadId, pr: PendingMerge["pr"]) => Effect.Effect<boolean, SqlError>,
  writeMergeFence: (fence: MergeFence) => Effect.Effect<void, SqlError>,
) => {
  const durableFence = <A>(body: Effect.Effect<A, SqlError>) =>
    durableCommit(sql, body).pipe(Effect.orDie);

  const durably = <A>(effect: Effect.Effect<A, SqlError>) =>
    durableRecord(sql, effect).pipe(Effect.mapError(unrecordedFrom));
  const deciding = (decision: PrMergeDecision) =>
    decideRevoking(sql, decision, Date.now(), threads);
  return {
    defaultPeriod: (id: CreationScope["workspace"]) =>
      activePeriod(sql, id).pipe(Effect.mapError(unrecordedFrom)),
    recordPrCreation: (scope: CreationScope, pr: CreatedPr, startedAt: number, period?: string) =>
      durably(
        Effect.gen(function* () {
          const thread = yield* threads.read(scope.worker);
          if (!thread) return;
          const current = creationScope(thread);
          if (
            !current ||
            current.identity !== scope.identity ||
            !createdInClone(current, pr.repo) ||
            current.worker !== scope.worker ||
            current.workerCreatedAt !== scope.workerCreatedAt ||
            current.workspace !== scope.workspace ||
            current.orchestrator !== scope.orchestrator ||
            current.project !== scope.project ||
            current.checkout !== scope.checkout ||
            current.branch !== scope.branch
          )
            return;
          const { workspace, caller } = yield* readThreadAuthority(thread, scope.orchestrator);
          if (
            !workspace ||
            workspace.workspace.id !== scope.workspace ||
            workspace.workspace.orchestratorThreadId !== scope.orchestrator ||
            !workspace.workspace.projectIds.includes(scope.project) ||
            caller?.role !== "orchestrator" ||
            caller.workspaceId !== scope.workspace
          )
            return;
          yield* insertCreation(
            sql,
            scope,
            pr,
            startedAt,
            period !== undefined &&
              mergesWhenReadyByDefault(workspace.charter) &&
              !thread.spawnedBy?.mergeHold &&
              period === (yield* activePeriod(sql, scope.workspace)),
          );
        }),
      ),
    clearRequests: (threadId) =>
      threadId === undefined
        ? durableFence(clearBootRequests(sql, holderScope.gone))
        : sql`DELETE FROM pending_requests WHERE thread_id = ${threadId}`.pipe(
            Effect.asVoid,
            Effect.orDie,
          ),
    reserveMergeFence: (fence, pr, excluding, authorized, authorityCaller) =>
      durableFence(
        Effect.gen(function* () {
          if (fence.pending === undefined)
            return yield* Effect.die("a launch fence needs its launch");
          const allowed = yield* launchStillAllowed(sql, fence.pending, threads, Date.now());
          if (allowed !== true) return allowed;
          if (yield* otherThreadBindsPr(excluding, pr)) return false;
          if (authorized !== undefined) {
            const owner = yield* threads.read(excluding);
            const context =
              owner === undefined
                ? undefined
                : yield* readThreadAuthority(owner, authorityCaller ?? excluding);
            if (!authorized(owner, context)) return false;
          }
          yield* writeMergeFence(fence);
          return true;
        }),
      ),
    reconcileMergeFence: (fence, expected, caller, authorized) =>
      durableFence(
        Effect.gen(function* () {
          const rows = yield* sql<{
            data: string;
          }>`SELECT launch AS data FROM merge_fences WHERE key = ${fence.key}`;
          const current =
            rows[0] === undefined
              ? undefined
              : Schema.decodeUnknownSync(MergeFence)(JSON.parse(rows[0].data));
          if (JSON.stringify(current?.pending) !== JSON.stringify(expected)) return false;
          const thread = yield* threads.read(expected.threadId);
          const context =
            thread === undefined ? undefined : yield* readThreadAuthority(thread, caller);
          if (!authorized(thread, context)) return false;
          yield* writeMergeFence(fence);
          return true;
        }),
      ),
    putMergeFence: (fence, landed) =>
      durableFence(
        Effect.gen(function* () {
          yield* writeMergeFence(fence);
          if (landed !== undefined)
            yield* sql`INSERT INTO pr_merge_landed (repo, number)
        VALUES (${landed.repo}, ${landed.number}) ON CONFLICT DO NOTHING`;
        }),
      ),
    takeDefaultAttempt: (id, pr) =>
      durably(
        Effect.gen(function* () {
          const owner = yield* threads.read(id);
          if (!owner?.spawnedBy) return undefined;
          const receipt = yield* receiptFor(
            sql,
            owner,
            yield* readThreadAuthority(owner, owner.spawnedBy.threadId),
            pr,
          );
          if (!receipt) return undefined;
          const all = yield* claims;
          return all.unknown.length || all.unknownParked.length || collision(owner, pr, all.threads)
            ? undefined
            : receipt;
        }),
      ),
    armDefault: (id, pr, eligible) =>
      durableRecord(
        sql,
        Effect.gen(function* () {
          const owner = yield* threads.read(id);
          if (
            !owner ||
            owner.parked ||
            !owner.boundPr ||
            !isMainPr(owner, pr) ||
            owner.boundPr.mergeWhenReady !== undefined ||
            owner.extraPrs?.some((extra) => samePr(extra, pr))
          )
            return undefined;
          const all = yield* claims;
          if (
            all.unknown.length ||
            all.unknownParked.length ||
            all.threads.some((t) => t.id !== id && claimsPr(t, pr))
          )
            return undefined;
          if (typeof eligible === "function") {
            if (!eligible(owner, yield* readThreadAuthority(owner, id))) return undefined;
          } else if (
            !owner.spawnedBy ||
            collision(owner, pr, all.threads) ||
            !(yield* receiptFor(
              sql,
              owner,
              yield* readThreadAuthority(owner, owner.spawnedBy.threadId),
              pr,
              eligible,
            ))
          )
            return undefined;
          const setAt = Date.now();
          const defaultAuthorization = yield* armDefaultDecision(sql, pr, id, setAt);
          if (defaultAuthorization === undefined) return undefined;
          yield* threads.write({
            ...owner,
            boundPr: {
              ...owner.boundPr,
              mergeWhenReady: {
                method: "squash",
                allowedBy: "autonomy",
                setAt,
                defaultAuthorization,
              },
            },
          });
          const written = yield* threads.read(id);
          const grant = yield* readPrMergeDecision(sql, pr);
          if (
            grant?.kind !== "defaultArmed" ||
            grant.owner !== id ||
            grant.authorization !== defaultAuthorization ||
            !written ||
            !isMainPr(written, pr) ||
            written.boundPr?.mergeWhenReady?.defaultAuthorization !== defaultAuthorization
          )
            return yield* new MergeDecisionUnrecorded({
              message: "The default merge intent did not persist.",
            });
          return written;
        }),
      ).pipe(
        Effect.mapError((error) =>
          error instanceof MergeDecisionUnrecorded ? error : unrecordedFrom(error),
        ),
      ),
    recordPrMergeDecision: (decision) => durably(deciding(decision)).pipe(Effect.asVoid),
    reserveMergeRequest: (requestId, threadId, stake) =>
      holderScope.acquire.pipe(
        Effect.flatMap((holder) =>
          stake.defaultAttempt !== undefined &&
          stake.decliner === "host" &&
          requestId.startsWith("exchange:")
            ? durably(
                reserveDefaultExchange(
                  sql,
                  requestId,
                  threadId,
                  stake.pr,
                  stake.defaultAttempt,
                  holder,
                ),
              ).pipe(
                Effect.flatMap((reserved) =>
                  reserved
                    ? Effect.void
                    : Effect.fail(
                        new MergeDecisionUnrecorded({
                          message: "The default attempt is no longer available.",
                        }),
                      ),
                ),
              )
            : durably(
                reserveRevoking(sql, requestId, threadId, stake, Date.now(), threads, holder),
              ),
        ),
      ),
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
    | "takeDefaultAttempt"
    | "defaultPeriod"
    | "recordPrCreation"
    | "clearRequests"
    | "putMergeFence"
    | "reserveMergeFence"
    | "reconcileMergeFence"
    | "armDefault"
    | "recordPrMergeDecision"
    | "reserveMergeRequest"
    | "resolveMergeRequest"
    | "endMergeExchange"
    | "releaseUnshownRequest"
    | "claimRestoration"
  >;
};
