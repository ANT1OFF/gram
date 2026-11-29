import {
  FINISHED_STATES,
  openStep,
  type PendingWake,
  type Thread,
  type WorkerLedgerEntry,
  type WorkerQuiet,
  type WorkerState,
} from "@gram/contracts";
import type { WorkerFacts } from "./ledger.ts";

// What the ledger flags about a worker beyond its state: armed automation, a silent stop, work left.

/** Automation armed on this worker: an idle turn can deliberately yield to these events. */
export const waitingOnAutomation = (
  thread: Thread,
  wakes: ReadonlyArray<PendingWake> = [],
): boolean =>
  wakes.length > 0 ||
  (thread.runWatches?.length ?? 0) > 0 ||
  [thread.boundPr, ...(thread.extraPrs ?? [])].some(
    (pr) => pr?.monitor === true || pr?.reviewMonitor === true || pr?.mergeWhenReady !== undefined,
  );

export const quietOfWorker = (facts: WorkerFacts, state: WorkerState): WorkerQuiet | undefined => {
  const report = facts.lastReport;
  const awaitingReply =
    (report?.state === "blocked" || report?.state === "question") &&
    (facts.memo?.lastInputAt === undefined || report.at >= facts.memo.lastInputAt);
  if (
    facts.thread.parked ||
    facts.compacting === true ||
    facts.thread.machineMove !== undefined ||
    facts.memo?.userIntervened ||
    facts.pendingRequests.length > 0 ||
    (facts.status !== "running" && waitingOnAutomation(facts.thread, facts.wakes)) ||
    FINISHED_STATES.has(state) ||
    state === "done" ||
    state === "blocked" ||
    state === "question" ||
    state === "error" ||
    awaitingReply
  )
    return undefined;
  if (facts.quiet !== undefined && facts.status === "running") return facts.quiet;
  if (
    (facts.status !== "idle" && facts.status !== "cold") ||
    (facts.memo?.background?.length ?? 0) > 0
  )
    return undefined;
  const quiet = facts.memo?.quiet;
  if (
    quiet === undefined ||
    facts.memo?.reportInTurn ||
    (facts.lastReport?.at ?? -Infinity) >= quiet.at
  )
    return undefined;
  return quiet;
};

/**
 * Work left that the worker's state doesn't show (`WorkerLedgerEntry.openWork`): its last turn
 * was cut short (a restart, a crash) after its last report and nobody asked it to stop, or it is
 * merged or delivered with steps of its thread plan still open.
 */
export const openWorkOf = (
  facts: Pick<WorkerFacts, "thread" | "status" | "lastTurn" | "lastReport" | "memo" | "plan">,
  state: WorkerState,
): WorkerLedgerEntry["openWork"] => {
  if (state === "archived" || facts.thread.parked) return undefined;
  const turn = facts.lastTurn;
  if (
    turn?.reason === "interrupted" &&
    turn.endedAt !== undefined &&
    (facts.status === "idle" || facts.status === "cold" || facts.status === "error") &&
    facts.memo?.stoppedTurn !== turn.id &&
    (facts.lastReport?.at ?? -Infinity) < turn.endedAt
  )
    return "turnCut";
  if (
    (state === "merged" || state === "delivered") &&
    (facts.plan?.plan?.steps ?? []).some(openStep)
  )
    return "planLeft";
  return undefined;
};
