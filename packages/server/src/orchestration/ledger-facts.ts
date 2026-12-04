import {
  isBoundBadge,
  type PrFacts,
  type PrStatus,
  type LimitWait,
  type Project,
  type Thread,
  type WorkerLedgerEntry,
} from "@gram/contracts";
import { repoFromPrUrl } from "@gram/git";

const MERGED: PrFacts = {
  state: "merged",
  checksGreen: true,
  approvedOnHead: true,
  mergeable: true,
};

/**
 * A worker's PR facts, the bound PR's first, with that one read as merged while its badge is still
 * to be looked up (a restart, an update) when the worker was completed on its merge and its
 * `settledMerge` records it. Without this a merged worker reads as open and in review, with no PR
 * to show for it.
 */
export const withSettledMerge = (
  facts: {
    readonly thread: Pick<Thread, "boundPr" | "settledMerge">;
    readonly badge: PrStatus | undefined;
    readonly completedReason: Thread["completedReason"];
  },
  prs: ReadonlyArray<PrFacts | undefined>,
): ReadonlyArray<PrFacts | undefined> => {
  const bound = facts.thread.boundPr;
  if (bound === undefined || facts.completedReason !== "prMerged") return prs;
  if (isBoundBadge(facts.badge, bound) || prs[0] !== undefined) return prs;
  const settled = (facts.thread.settledMerge?.merged ?? []).some(
    (mark) =>
      mark.number === bound.number &&
      repoFromPrUrl(mark.url)?.toLowerCase() === bound.repo.toLowerCase(),
  );
  return settled ? [MERGED, ...prs.slice(1)] : prs;
};

/** A project's local gate as a ledger row carries it: off where no check is configured. */
export const localGateOf = (project: Project | undefined) =>
  project?.localCheckUnavailable !== undefined
    ? { localGate: project.localCheckUnavailable }
    : project === undefined || (project.localCheck?.command?.trim() ?? "") !== ""
      ? {}
      : {
          localGate: `no local check configured for ${project.name}; local gate OFF — CI and GitHub rules apply`,
        };

/** `Thread.limitWait` as the ledger says it: when it resumes, since when, and a refused try. */
export const workerLimitWait = (wait: LimitWait): NonNullable<WorkerLedgerEntry["limitWait"]> => ({
  kind: wait.kind,
  resumeAt: wait.resumeAt,
  since: wait.since,
  ...(wait.cleared === undefined ? {} : { cleared: wait.cleared }),
  ...(wait.refused === undefined ? {} : { refused: wait.refused }),
});
