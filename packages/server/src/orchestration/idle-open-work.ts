import type { WorkerLedgerEntry } from "@gram/contracts";

/** How long a worker sits at rest with open work and nothing to wake it before its orchestrator hears. */
export const IDLE_OPEN_WORK_MS = 20 * 60_000;
/** The least time between two tellings about the same worker. */
export const IDLE_OPEN_WORK_REPEAT_MS = 60 * 60_000;
/** How often each workspace's workers are looked over for it. */
export const IDLE_OPEN_WORK_SWEEP_MS = 5 * 60_000;
/** The wake reason a digest carrying such a line gives. */
export const IDLE_OPEN_WORK_REASON = "a worker sits idle with open work";

/** What `idleWithOpenWork` reads of one worker beside its ledger row. */
export interface IdleWorkerFacts {
  readonly worker: Pick<
    WorkerLedgerEntry,
    | "state"
    | "status"
    | "lastReport"
    | "reportStands"
    | "openWork"
    | "wakes"
    | "runWatches"
    | "waitingOnAutomation"
    | "limitWait"
    | "pendingRequests"
    | "userIntervened"
    | "compacting"
    | "moving"
  >;
  /** Archived (`Thread.parked`), or marked completed by the user or itself (not by a merge). */
  readonly parked: boolean;
  /** The user paused its workspace or its feature. */
  readonly paused: boolean;
  /** Its last turn, if it had one. */
  readonly lastTurn?:
    | { readonly id: string; readonly startedAt: number; readonly endedAt?: number | undefined }
    | undefined;
  /** The last turn the user or its orchestrator asked to stop (`WorkerMemo.stoppedTurn`). */
  readonly stoppedTurn?: string | undefined;
  /** `Thread.lastActivityAt`. */
  readonly lastActivityAt: number;
  /** Epoch ms of the latest input it was given (`WorkerMemo.lastInputAt`). */
  readonly lastInputAt?: number | undefined;
  /** Its open Waiting-on-you cards (`wait_on_user`). */
  readonly openWaits: number;
  /** Its open `ask_question`s. */
  readonly openQuestions: number;
  /** Background shells, subagents or workflows it has going, which come back to it. */
  readonly background: number;
  /** When its orchestrator was last told of it (`WorkerMemo.idleToldAt`). */
  readonly toldAt?: number | undefined;
  readonly now: number;
}

const AT_REST = new Set(["idle", "cold", "error"]);

/** The open work a worker has, in a few words; `undefined` when it has none. */
const openWorkText = (worker: IdleWorkerFacts["worker"]): string | undefined => {
  if (worker.openWork === "turnCut") return "its last turn was cut short";
  if (worker.openWork === "planLeft") return "plan steps left after its merge";
  const report = worker.lastReport;
  if (report?.state === "done") return undefined;
  if (report === undefined) return "it hasn't reported";
  return worker.reportStands === true
    ? `its ${report.state} report stands, with nothing sent to it since`
    : `its last report is ${report.state}`;
};

/**
 * Why a worker counts as stuck, or `undefined`: it has open work (no `done` report, plan steps
 * left after its merge, or a cut last turn) and has sat at rest for `IDLE_OPEN_WORK_MS` with
 * nothing set to bring it back: no wake, monitor, Waiting-on-you card, request or question, usage
 * limit wait or background work, and no activity. An archived or paused worker, one the user is
 * talking to, and one whose last turn the user or its orchestrator stopped are never stuck. Once
 * told, it is told again only after `IDLE_OPEN_WORK_REPEAT_MS`. Telling is all this decides:
 * nothing here resumes, wakes or messages the worker.
 */
export const idleWithOpenWork = (
  facts: IdleWorkerFacts,
): { readonly why: string; readonly idleMin: number } | undefined => {
  const { worker } = facts;
  if (
    worker.state === "archived" ||
    facts.parked ||
    facts.paused ||
    !AT_REST.has(worker.status) ||
    worker.userIntervened ||
    worker.compacting === true ||
    worker.moving === true ||
    worker.waitingOnAutomation === true ||
    (worker.wakes?.length ?? 0) > 0 ||
    (worker.runWatches?.length ?? 0) > 0 ||
    worker.limitWait !== undefined ||
    worker.pendingRequests.length > 0 ||
    facts.openWaits > 0 ||
    facts.openQuestions > 0 ||
    facts.background > 0 ||
    (facts.lastTurn !== undefined && facts.stoppedTurn === facts.lastTurn.id)
  )
    return undefined;
  const why = openWorkText(worker);
  if (why === undefined) return undefined;
  const since = Math.max(
    facts.lastActivityAt,
    facts.lastInputAt ?? -Infinity,
    worker.lastReport?.at ?? -Infinity,
    facts.lastTurn?.endedAt ?? facts.lastTurn?.startedAt ?? -Infinity,
  );
  if (facts.now - since < IDLE_OPEN_WORK_MS) return undefined;
  if (facts.toldAt !== undefined && facts.now - facts.toldAt < IDLE_OPEN_WORK_REPEAT_MS)
    return undefined;
  return { why, idleMin: Math.floor((facts.now - since) / 60_000) };
};

/** The digest line about one stuck worker. */
export const idleOpenWorkNote = (
  worker: Pick<WorkerLedgerEntry, "title" | "threadId">,
  stuck: { readonly why: string; readonly idleMin: number },
): string =>
  `Worker "${worker.title}" [thread ${worker.threadId}] has sat idle ${stuck.idleMin} min with open work (${stuck.why}) and nothing set to wake it. Read its last messages with get_thread, then message it, or archive it if nothing is left.`;
