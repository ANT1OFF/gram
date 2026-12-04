import type {
  DigestWakeAlso,
  WorkerLedgerEntry,
  WorkerReportState,
  WorkerState,
} from "@gram/contracts";

/**
 * How soon something a digest would say needs the orchestrator. `now` wakes it within the
 * debounce; `later` rides along on the next `now` digest, or on one of its own once
 * `COALESCE_WINDOW_MS` has passed without one; `none` never wakes it and is left to `list_workers`.
 */
export type Urgency = "now" | "later" | "none";

/** How long `later` items wait for a `now` digest to ride along on before they get their own. */
export const COALESCE_WINDOW_MS = 20 * 60_000;

const RANK: Readonly<Record<Urgency, number>> = { none: 0, later: 1, now: 2 };

/** The more urgent of two. */
export const moreUrgent = (a: Urgency, b: Urgency): Urgency => (RANK[a] >= RANK[b] ? a : b);

const ACT_ON: ReadonlySet<WorkerState> = new Set<WorkerState>([
  "error",
  "needsUser",
  "blocked",
  "question",
  "done",
  "readyToMerge",
  "delivered",
  "merged",
]);

const QUIET: ReadonlySet<WorkerState> = new Set<WorkerState>(["briefed", "working"]);

/**
 * A worker's move from `from` (absent for one new to the ledger) to `to`. Reaching a state the
 * orchestrator acts on is `now`; a worker coming back from archived too. A pull request opening
 * or going back to work is `later`, or `now` with `pullRequests`. Moves between briefed and
 * working are a spawn or a turn starting: `none`.
 */
export const stateUrgency = (
  from: WorkerState | undefined,
  to: WorkerState,
  also: ReadonlySet<DigestWakeAlso>,
): Urgency => {
  if (from === to) return "none";
  if (ACT_ON.has(to) || from === "archived") return "now";
  if (QUIET.has(to) && (from === undefined || QUIET.has(from))) return "none";
  return also.has("pullRequests") ? "now" : "later";
};

/** A report in `state`: a decision, a blocker or a finish is `now`; progress `later`. */
export const reportUrgency = (
  state: WorkerReportState,
  also: ReadonlySet<DigestWakeAlso>,
): Urgency => (state !== "progress" || also.has("progress") ? "now" : "later");

type Pr = NonNullable<WorkerLedgerEntry["pr"]>;

const openPrsOf = (worker: WorkerLedgerEntry): ReadonlyArray<Pr> =>
  [
    worker.pr,
    ...(worker.morePrs ?? []),
    ...(worker.alsoIn ?? []).flatMap((repo) => [repo.pr, ...(repo.morePrs ?? [])]),
  ].filter((pr): pr is Pr => pr?.state === "open");

/**
 * A change in what a worker waits on, by what it now is. A request on the user, a verified
 * conflict and a dependency closed unmerged are `now`. Failing checks and requested changes are the worker's to fix, and its own
 * monitor wakes it: `later`, or `now` with `checks`. Anything else (checks pending or passing, a
 * hold, a dependency, a review in flight, a merge state) is `none`, or `later` with `checks`.
 */
export const actionUrgency = (
  worker: WorkerLedgerEntry,
  also: ReadonlySet<DigestWakeAlso>,
): Urgency => {
  if (worker.pendingRequests.length > 0) return "now";
  const prs = openPrsOf(worker);
  if (prs.some((pr) => pr.mergeState === "DIRTY")) return "now";
  if (prs.some((pr) => (pr.dependsOn ?? []).some((dependency) => dependency.state === "closed")))
    return "now";
  const toFix = prs.some(
    (pr) =>
      pr.checks?.startsWith("failing") === true ||
      pr.verdictOnHead === "changesRequested" ||
      pr.reviewDecision === "CHANGES_REQUESTED",
  );
  if (also.has("checks")) return toFix ? "now" : "later";
  return toFix ? "later" : "none";
};

/**
 * A worker at rest with nothing of its own armed to wake it: whatever it last said, it waits on
 * someone, so its report can't wait for a quiet while.
 */
export const waitsOnSomeone = (worker: WorkerLedgerEntry | undefined): boolean =>
  worker !== undefined &&
  (worker.status === "idle" || worker.status === "cold") &&
  worker.waitingOnAutomation !== true &&
  (worker.wakes?.length ?? 0) === 0 &&
  (worker.runWatches?.length ?? 0) === 0;

/** A diff's urgency as `DigestDiff` carries it. */
export const wakeOf = (urgency: Urgency) => ({
  worthWaking: urgency === "now",
  later: urgency === "later",
});
