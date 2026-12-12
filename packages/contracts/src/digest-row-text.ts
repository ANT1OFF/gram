import { inline } from "./agent-text.ts";
import type { WorkerLedgerEntry, WorkerPr, WorkerPrDependency } from "./orchestration.ts";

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

/**
 * What Gram will do about merging a PR, as a row gives it: armed, held and why, or flagged as green
 * and mergeable with nothing set to merge or hold it. Nothing for a PR with no intent and no flag.
 */
export const mergeIntentText = (
  pr: Pick<WorkerPr, "state" | "mergeWhenReady" | "unarmedReadyMin">,
): ReadonlyArray<string> => {
  if (pr.state !== undefined && pr.state !== "open") return [];
  const intent = pr.mergeWhenReady;
  if (intent === undefined)
    return pr.unarmedReadyMin === undefined
      ? []
      : [`green and mergeable ${pr.unarmedReadyMin} min, neither armed nor held`];
  if (intent.hold === undefined) {
    const after = (intent.after ?? []).map((ref) => `${ref.repo}#${ref.number}`);
    return [
      `merge armed${after.length === 0 ? "" : ` after ${after.join(", ")}`}${intent.refused === true ? ", refused on this head" : ""}`,
    ];
  }
  const facts = [
    intent.heldBy === "orchestrator" ? "by you" : "by the worker",
    ...(intent.heldMin === undefined ? [] : [`${intent.heldMin} min`]),
    ...(intent.holdWaitsOn === "agent" ? ["waits on an agent"] : []),
    ...(intent.holdIdle === true ? ["nothing set to end it"] : []),
  ];
  return [`merge held (${facts.join(", ")}): "${inline(intent.hold, REASON_MAX)}"`];
};

/** A PR's local check as a row gives it: a queued one is only "queued". */
export const localCheckText = (check: NonNullable<WorkerPr["localCheck"]>): string =>
  check.reason?.startsWith("queued") === true
    ? "local check queued"
    : `local check ${check.status}${check.reason === undefined ? "" : `: ${inline(check.reason, REASON_MAX)}`}`;

/** A project's local gate as a digest row gives it; `list_workers` has the whole reason. */
export const localGateText = (gate: string): string =>
  gate.includes("local gate OFF") ? "local gate off" : inline(gate, REASON_MAX);

const DONE_WITH_UNREAD = "done, with a newer message unread";

/**
 * A row's state as the digest names it: a `doneWithUnread` row reads "done, with a newer message
 * unread" in place of `working`, or beside a state its pull request gives it.
 */
export const rowStateText = (
  worker: Pick<WorkerLedgerEntry, "state" | "doneWithUnread">,
): string =>
  worker.doneWithUnread !== true
    ? worker.state
    : worker.state === "working"
      ? DONE_WITH_UNREAD
      : `${worker.state} (${DONE_WITH_UNREAD})`;

const dependencyText = (dependency: WorkerPrDependency): string => {
  const facts = [
    ...(dependency.state === undefined || dependency.state === "open" ? [] : [dependency.state]),
    ...(dependency.rounds === undefined || dependency.rounds === 0
      ? []
      : [`round ${dependency.rounds}`]),
    ...(dependency.verdictOnHead === undefined
      ? []
      : [dependency.verdictOnHead === "changesRequested" ? "changes requested" : "approved"]),
    ...(dependency.threadId === undefined ? [] : [`thread ${dependency.threadId}`]),
    ...(dependency.mergeAfter === false ? ["needn't merge first"] : []),
    ...(dependency.setBy === "orchestrator" ? [] : ["declared by the worker"]),
  ];
  return `${dependency.repo}#${dependency.number}${facts.length === 0 ? "" : ` (${facts.join(", ")})`}`;
};

/** A worker's PR as a digest row gives it, with what it depends on. */
export const prText = (pr: WorkerPr): string => {
  const merge = mergeText(pr);
  const facts = [
    ...(pr.state === undefined || pr.state === "open" ? [] : [pr.state]),
    ...(pr.checks === undefined ? [] : [`checks ${pr.checks}`]),
    ...(pr.verdictOnHead === undefined ? [] : [`verdict ${pr.verdictOnHead}`]),
    ...(merge === undefined ? [] : [merge]),
    ...(pr.localCheck === undefined ? [] : [localCheckText(pr.localCheck)]),
    ...mergeIntentText(pr),
  ];
  const chain = (pr.dependsOn ?? []).map((dependency) => ` ← ${dependencyText(dependency)}`);
  return `PR ${pr.repo}#${pr.number}${facts.length === 0 ? "" : ` (${facts.join(", ")})`}${chain.join("")}`;
};
