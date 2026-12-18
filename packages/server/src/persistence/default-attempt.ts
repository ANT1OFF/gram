import { mergesWhenReadyByDefault, samePr, type Thread, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { randomUUID } from "node:crypto";
import { bindingOf, type PrRef } from "../git/extra-prs.ts";
import { mergeDelegationStands } from "../orchestration/rules.ts";
import { SqlClient } from "../platform/unstable.ts";
import { createdInClone, creationScope } from "./pr-creations.ts";
import type { ThreadUpdateContext } from "./thread-store.ts";
import type { MergeDecisionUnrecorded } from "./pr-merge-decisions.ts";

/** NULL keeps old receipts and writers, and creations made with the option off, ineligible. */
export const defaultAttempts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE pr_creations ADD COLUMN default_attempt TEXT`;
});

export interface DefaultAttempt {
  readonly nonce: string;
  readonly scope: string;
  readonly projects: string;
  readonly started: number;
  readonly recorded: number;
}

export interface AttemptStore {
  takeDefaultAttempt(
    id: ThreadId,
    pr: PrRef,
  ): Effect.Effect<DefaultAttempt | undefined, MergeDecisionUnrecorded>;
}

export const eligibleWorker = (t: Thread, ctx: ThreadUpdateContext, pr: PrRef) => {
  const state = ctx.workspace;
  const scope = creationScope(t);
  return (
    scope !== undefined &&
    state !== undefined &&
    state.workspace.id === scope.workspace &&
    state.workspace.orchestratorThreadId === scope.orchestrator &&
    state.workspace.projectIds.includes(scope.project) &&
    mergesWhenReadyByDefault(state.charter) &&
    t.babysit === undefined &&
    t.spawnedBy?.mergeHold === undefined &&
    t.boundPr !== undefined &&
    samePr(t.boundPr, pr) &&
    !t.boundPr.mergeWhenReady &&
    !t.extraPrs?.some((extra) => samePr(extra, pr)) &&
    ctx.caller?.role === "orchestrator" &&
    !ctx.caller.parked &&
    ctx.caller.readableBy === t.readableBy &&
    mergeDelegationStands({ callerId: scope.orchestrator, caller: ctx.caller, target: t, state })
  );
};

export const collision = (owner: Thread, pr: PrRef, threads: ReadonlyArray<Thread>) =>
  threads.some(
    (other) =>
      other.id !== owner.id &&
      (bindingOf(other, pr) !== undefined ||
        [other.checkout, ...(other.extraCheckouts ?? [])].some(
          (checkout) => checkout.branch === owner.checkout.branch,
        )),
  );

export const receiptFor = (
  sql: SqlClient.SqlClient,
  owner: Thread,
  ctx: ThreadUpdateContext,
  pr: PrRef,
  attempt?: DefaultAttempt,
) =>
  Effect.gen(function* () {
    const nonce = attempt?.nonce ?? randomUUID();
    if (!attempt) {
      const rows = yield* sql`UPDATE pr_creations SET default_attempt=${nonce}
        WHERE repo=${pr.repo} AND number=${pr.number} AND worker=${owner.id}
        AND default_attempt='pending' RETURNING number`;
      if (rows.length !== 1) return undefined;
    }
    const scope = creationScope(owner);
    if (!scope || !createdInClone(scope, pr.repo) || !eligibleWorker(owner, ctx, pr))
      return undefined;
    const projects = JSON.stringify(ctx.workspace?.workspace.projectIds);
    if (attempt && (attempt.projects !== projects || attempt.scope !== JSON.stringify(scope)))
      return undefined;
    const [proof] = yield* sql<{
      started: number;
      recorded: number;
    }>`SELECT started_at AS started,recorded_at AS recorded FROM pr_creations
 WHERE repo=${pr.repo} AND number=${pr.number} AND worker=${scope.worker}
 AND EXISTS (SELECT 1 FROM projects WHERE id=${scope.project} AND origin_identity=${scope.identity})
 AND worker_created_at=${scope.workerCreatedAt} AND workspace=${scope.workspace}
 AND orchestrator=${scope.orchestrator} AND project=${scope.project}
 AND checkout=${scope.checkout} AND branch=${scope.branch} AND default_attempt=${nonce}
 AND started_at >= worker_created_at AND recorded_at BETWEEN started_at AND ${Date.now()}
 AND started_at >= (SELECT at FROM pr_merge_decision_marks WHERE key='since' AND typeof(at)='integer' AND at>0 AND detail IS NULL)
 AND NOT EXISTS (SELECT 1 FROM pr_merge_decision_marks WHERE key<>'since')
 AND NOT EXISTS (SELECT 1 FROM pr_merge_decisions WHERE repo=${pr.repo} AND number=${pr.number})
 AND NOT EXISTS (SELECT 1 FROM pr_merge_requests WHERE repo=${pr.repo} AND number=${pr.number})
 AND NOT EXISTS (SELECT 1 FROM pr_merge_landed WHERE repo=${pr.repo} AND number=${pr.number})`;
    if (!proof || !Number.isSafeInteger(proof.started) || !Number.isSafeInteger(proof.recorded))
      return undefined;
    if (attempt)
      return attempt.started === proof.started && attempt.recorded === proof.recorded
        ? attempt
        : undefined;
    return { ...proof, nonce, projects, scope: JSON.stringify(scope) };
  });

/**
 * The consumed receipt already makes this a one-shot exchange. Keep the durable reservation
 * through the hook, without writing a decision in anticipation of a card that cannot be shown.
 * A refusal or interruption records its own veto. Boot handles an orphan as interrupted.
 */
export const reserveDefaultExchange = (
  sql: SqlClient.SqlClient,
  request: string,
  caller: ThreadId,
  pr: PrRef & { readonly owner?: string | undefined },
  nonce: string,
  holder: string,
) =>
  sql`INSERT INTO pr_merge_requests(thread_id,request_id,repo,number,reserved_at,holder_id)
 SELECT ${caller},${request},repo,number,${Date.now()},${holder} FROM pr_creations
 WHERE repo=${pr.repo} AND number=${pr.number} AND worker=${pr.owner ?? null}
 AND orchestrator=${caller} AND default_attempt=${nonce} AND default_attempt<>'pending'
 AND NOT EXISTS(SELECT 1 FROM pr_merge_decisions WHERE repo=${pr.repo} AND number=${pr.number})
 AND NOT EXISTS(SELECT 1 FROM pr_merge_requests WHERE repo=${pr.repo} AND number=${pr.number})
 RETURNING number`.pipe(Effect.map((rows) => rows.length === 1));
