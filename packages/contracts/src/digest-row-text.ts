import { inline } from "./agent-text.ts";
import type { WorkerPr } from "./orchestration.ts";

const REASON_MAX = 200;

const MERGE_WORDS: Readonly<Record<string, string | undefined>> = {
  CLEAN: "mergeable",
  HAS_HOOKS: "mergeable",
  DIRTY: "conflicts with its base",
  BEHIND: "behind its base",
  BLOCKED: "blocked by a required review or rule",
  DRAFT: "draft",
  UNSTABLE: undefined,
  UNKNOWN: undefined,
};

/** GitHub's merge state where it says something the checks don't: never on a closed or merged PR. */
export const mergeText = (pr: Pick<WorkerPr, "state" | "mergeState">): string | undefined => {
  if ((pr.state !== undefined && pr.state !== "open") || pr.mergeState === undefined)
    return undefined;
  return pr.mergeState in MERGE_WORDS ? MERGE_WORDS[pr.mergeState] : `merge ${pr.mergeState}`;
};

/** A PR's local check as a row gives it: a queued one is only "queued". */
export const localCheckText = (check: NonNullable<WorkerPr["localCheck"]>): string =>
  check.reason?.startsWith("queued") === true
    ? "local check queued"
    : `local check ${check.status}${check.reason === undefined ? "" : `: ${inline(check.reason, REASON_MAX)}`}`;

/** A project's local gate as a digest row gives it; `list_workers` has the whole reason. */
export const localGateText = (gate: string): string =>
  gate.includes("local gate OFF") ? "local gate off" : inline(gate, REASON_MAX);
