import {
  CompletedReason,
  PendingRequest,
  PlanItem,
  ThreadId,
  ThreadPlan,
  TurnEndReason,
  TurnId,
  UsageSummary,
  withoutHelperSteps,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlClient } from "../platform/unstable.ts";
import { decodeStored, readableRow, type UnreadableLog } from "./stored.ts";
import type { ThreadPlanRecord, TurnRecord } from "./thread-store.ts";

export interface LedgerRead {
  requests: PendingRequest[];
  lastTurn: TurnRecord | undefined;
  usage: UsageSummary | undefined;
  completedReason: CompletedReason | undefined;
  plan: ThreadPlanRecord;
}
export const TurnPlanJson = Schema.Array(PlanItem);
const isCompletedReason = Schema.is(CompletedReason);
export const completedReasonOf = (reason: string | null | undefined) =>
  isCompletedReason(reason) ? reason : undefined;
const isTurnEndReason = Schema.is(TurnEndReason);
export const turnEndReasonOf = (reason: string | null | undefined) =>
  isTurnEndReason(reason) ? reason : undefined;
export interface TurnRow {
  id: string;
  thread_id: string;
  started_at: number;
  ended_at: number | null;
  reason: string | null;
}

export const turnRecord = (r: TurnRow): TurnRecord => ({
  id: TurnId.make(r.id),
  threadId: ThreadId.make(r.thread_id),
  startedAt: Number(r.started_at),
  endedAt: r.ended_at === null ? undefined : Number(r.ended_at),
  reason: turnEndReasonOf(r.reason),
});
export const decodePlan = (
  unreadable: UnreadableLog,
  threadId: string,
  row: { plan: string | null; turn_plan: string | null } | undefined,
) =>
  Effect.gen(function* () {
    const plan = row?.plan == null ? undefined : decodeStored(ThreadPlan, row.plan);
    const turnPlan = row?.turn_plan == null ? undefined : decodeStored(TurnPlanJson, row.turn_plan);
    const record: ThreadPlanRecord = {
      plan:
        plan === undefined
          ? undefined
          : withoutHelperSteps(yield* readableRow(unreadable, "thread_plans.plan", threadId, plan)),
      turnPlan:
        turnPlan === undefined
          ? undefined
          : yield* readableRow(unreadable, "thread_plans.turn_plan", threadId, turnPlan),
    };
    return {
      record,
      unreadPlan: plan?.ok === false ? row!.plan! : undefined,
      unreadTurnPlan: turnPlan?.ok === false ? row!.turn_plan! : undefined,
    };
  });
export const readLedger = (
  sql: SqlClient.SqlClient,
  unreadable: UnreadableLog,
  ids: ReadonlyArray<ThreadId>,
) =>
  Effect.gen(function* () {
    const result = new Map<ThreadId, LedgerRead>();
    if (ids.length === 0) return result;
    const keys = JSON.stringify(ids);
    // Drive both lookups from the caller's worker set. The latest inserted turn
    // and latest billed turn can differ even when there is no running turn.
    const workers = yield* sql<{
      worker: ThreadId;
      completed_reason: string | null;
      plan: string | null;
      turn_plan: string | null;
      id: string | null;
      started_at: number;
      ended_at: number | null;
      reason: string | null;
      usage_id: string | null;
      usage: string | null;
    }>`SELECT w.value AS worker, t.completed_reason, p.plan, p.turn_plan,
            last.id, last.started_at, last.ended_at, last.reason, billed.id AS usage_id, billed.usage
            FROM json_each(${keys}) w
            LEFT JOIN threads t ON t.id = w.value
            LEFT JOIN thread_plans p ON p.thread_id = w.value
            LEFT JOIN turns last ON last.rowid = (
              SELECT MAX(rowid) FROM turns WHERE thread_id = w.value)
            LEFT JOIN turns billed ON billed.rowid = (
              SELECT rowid FROM turns WHERE thread_id = w.value
                AND ended_at IS NOT NULL AND usage IS NOT NULL
              ORDER BY ended_at DESC, rowid DESC LIMIT 1)`;
    for (const row of workers) {
      result.set(row.worker, {
        requests: [],
        lastTurn:
          row.id === null ? undefined : turnRecord({ ...row, id: row.id, thread_id: row.worker }),
        usage:
          row.usage === null || row.usage_id === null
            ? undefined
            : yield* readableRow(
                unreadable,
                "turns.usage",
                row.usage_id,
                decodeStored(UsageSummary, row.usage),
              ),
        completedReason: completedReasonOf(row.completed_reason),
        plan: (yield* decodePlan(unreadable, row.worker, row)).record,
      });
    }
    const requests = yield* sql<{ thread_id: ThreadId; id: string; request: string }>`
            SELECT thread_id,id,request FROM pending_requests
            WHERE thread_id IN (SELECT value FROM json_each(${keys}))
            ORDER BY thread_id, created_at, rowid`;
    for (const row of requests) {
      const request = yield* readableRow(
        unreadable,
        "requests",
        row.thread_id + "/" + row.id,
        decodeStored(PendingRequest, row.request),
      );
      if (request !== undefined) result.get(row.thread_id)!.requests.push(request);
    }
    return result;
  });
