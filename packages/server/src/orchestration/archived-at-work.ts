import type { AgentKind, DigestChange, WorkerLedgerEntry, WorkerState } from "@gram/contracts";

/** A worker as the last acknowledged digest had it, for the next one to say what changed. */
export interface WorkerSnapshot {
  readonly state: WorkerState;
  readonly feature: string;
  readonly title: string;
  readonly agent?: AgentKind | undefined;
  readonly interface?: string | undefined;
  readonly overlapsWith: ReadonlyArray<string>;
  readonly actionKey?: string | undefined;
  /** What it waited on that the orchestrator was told of at once (`actNowKeys`). */
  readonly actNow?: ReadonlyArray<string> | undefined;
  readonly reportKey?: string | undefined;
  readonly turnEnds?: number | undefined;
  readonly quietKey?: string | undefined;
  readonly worktreeMissing?: true | undefined;
  /** For an archived worker at work: `runs`, and each request it had open. */
  readonly atWork?: ReadonlyArray<string> | undefined;
  readonly failing?: ReadonlyArray<string> | undefined;
  readonly orphaned?: ReadonlyArray<string> | undefined;
}

type Worker = Pick<
  WorkerLedgerEntry,
  "threadId" | "feature" | "title" | "state" | "status" | "pendingRequests"
>;

const RUNS = "runs";

/** What an archived worker is at, for its snapshot; nothing for one at rest or not archived. */
export const archivedAtWork = (worker: Worker): Pick<WorkerSnapshot, "atWork"> => {
  if (worker.state !== "archived") return {};
  const asked = worker.pendingRequests.map((request) => request.requestId ?? request.kind);
  const runs = worker.status === "running" || worker.status === "starting";
  return runs || asked.length > 0 ? { atWork: [RUNS, ...asked] } : {};
};

/**
 * The digest's change for an archived worker that has started to run, or asked something, since
 * `before`: nobody else is told, as an archived thread's asks are on no list. Once for each.
 */
export const archivedAtWorkChange = (
  worker: Worker,
  before: WorkerSnapshot | undefined,
): DigestChange | undefined => {
  const news = (archivedAtWork(worker).atWork ?? []).filter(
    (each) => before?.atWork?.includes(each) !== true,
  );
  if (news.length === 0) return undefined;
  const request = worker.pendingRequests.find((each) => news.includes(each.requestId ?? each.kind));
  return {
    threadId: worker.threadId,
    feature: worker.feature,
    title: worker.title,
    ...(before === undefined ? {} : { from: before.state }),
    to: worker.state,
    note: `archived, but at work: ${request === undefined ? "its session runs" : `it waits on the user (${request.kind})`}`,
  };
};
