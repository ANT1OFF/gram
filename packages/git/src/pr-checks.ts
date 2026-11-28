import type { ChecksRollup } from "@gram/contracts";

type Json = Record<string, unknown>;

const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: Json, key: string): string => {
  const v = value[key];
  return typeof v === "string" ? v : "";
};
const optionalStr = (value: Json, key: string): string | undefined => str(value, key) || undefined;
const arr = (value: unknown): Array<Json> => (Array.isArray(value) ? value.filter(isJson) : []);
const record = (value: unknown): Json | undefined => (isJson(value) ? value : undefined);

const field = (entry: Json, key: string) => str(entry, key).toUpperCase();

const checkIsFailure = (conclusion: string, state: string): boolean =>
  ["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion) ||
  state === "FAILURE" ||
  state === "ERROR";

interface Attempt {
  readonly workflow: string;
  readonly run: number;
  readonly done: boolean;
}

const attemptOf = (entry: Json): Attempt | undefined => {
  const suite = record(entry["checkSuite"]);
  const workflowRun = record(suite?.["workflowRun"]);
  const run = workflowRun?.["runNumber"];
  const workflowId = record(workflowRun?.["workflow"])?.["databaseId"];
  if (workflowRun === undefined || typeof run !== "number" || typeof workflowId !== "number")
    return undefined;
  return {
    workflow: `${workflowId}:${str(workflowRun, "event")}`,
    run,
    done: field(suite ?? {}, "status") === "COMPLETED",
  };
};

const awaitingRerun = ({ conclusion: _, ...entry }: Json): Json => ({ ...entry, status: "QUEUED" });

/**
 * `rollup` over the latest attempt of each workflow: GitHub keeps every run's check runs on the
 * head, so a run cancelled when a newer run of the same workflow and event started (concurrency, a
 * PR marked ready) still lists its failed or never-expanded jobs (`tests ${{ matrix.shard }}/2`).
 * An older run's check drops once the newest run (by run number) reports a check of its name or
 * completes; until then it waits, queued, so a required check the newest run has yet to start is
 * never skipped. Only GraphQL's `checkSuite { status workflowRun }` says which run a check belongs
 * to: rows without it (`gh pr view --json`, status contexts, checks outside Actions) all count.
 */
export const latestAttempts = (rollup: unknown): Array<Json> => {
  const entries = arr(rollup);
  const newest = new Map<string, { readonly attempt: Attempt; readonly names: Set<string> }>();
  for (const entry of entries) {
    const attempt = attemptOf(entry);
    if (attempt === undefined) continue;
    const known = newest.get(attempt.workflow);
    if (known === undefined || attempt.run > known.attempt.run)
      newest.set(attempt.workflow, { attempt, names: new Set() });
  }
  if (newest.size === 0) return entries;
  for (const entry of entries) {
    const attempt = attemptOf(entry);
    const latest = attempt === undefined ? undefined : newest.get(attempt.workflow);
    if (latest !== undefined && attempt?.run === latest.attempt.run)
      latest.names.add(str(entry, "name"));
  }
  return entries.flatMap((entry) => {
    const attempt = attemptOf(entry);
    const latest = attempt === undefined ? undefined : newest.get(attempt.workflow);
    if (latest === undefined || attempt?.run === latest.attempt.run) return [entry];
    return latest.attempt.done || latest.names.has(str(entry, "name"))
      ? []
      : [awaitingRerun(entry)];
  });
};

/**
 * Collapse a mixed CheckRun/StatusContext rollup over the latest attempts. Failing beats pending
 * beats passing. A cancelled check nothing replaced is not a pass: it reads as pending, waiting on
 * a rerun.
 */
export const rollupStatus = (rollup: unknown): ChecksRollup => rollupOf(latestAttempts(rollup));

const rollupOf = (entries: ReadonlyArray<Json>): ChecksRollup => {
  if (entries.length === 0) return "none";
  let pending = false;
  for (const entry of entries) {
    const conclusion = field(entry, "conclusion");
    const state = field(entry, "state");
    if (checkIsFailure(conclusion, state)) return "failing";
    const status = field(entry, "status");
    if (
      (status !== "" && status !== "COMPLETED") ||
      state === "PENDING" ||
      state === "EXPECTED" ||
      conclusion === "CANCELLED"
    ) {
      pending = true;
    }
  }
  return pending ? "pending" : "passing";
};

/**
 * The rollup over the checks branch protection requires, or `undefined` when none is marked
 * required: GitHub wasn't asked (the REST path), or can't say, and then every check counts.
 */
export const requiredRollupStatus = (rollup: unknown): ChecksRollup | undefined => {
  const required = latestAttempts(rollup).filter((entry) => entry["isRequired"] === true);
  return required.length === 0 ? undefined : rollupOf(required);
};

/**
 * The checks `requiredChecksOf` reads (the required ones, else all) are failing, and a failed one
 * belongs to a workflow run whose check suite hasn't completed: GitHub reruns a run's failed jobs
 * only once the whole run is done. A failure outside Actions, or a row without its suite (`gh pr
 * view --json`), never holds a rerun up.
 */
export const failedRunInProgress = (rollup: unknown): boolean => {
  const latest = latestAttempts(rollup);
  const required = latest.filter((entry) => entry["isRequired"] === true);
  const counted = required.length === 0 ? latest : required;
  return counted.some((entry) => {
    if (!checkIsFailure(field(entry, "conclusion"), field(entry, "state"))) return false;
    const suite = record(entry["checkSuite"]);
    return (
      suite !== undefined && field(suite, "status") !== "" && field(suite, "status") !== "COMPLETED"
    );
  });
};

export type CheckStatus = "passing" | "failing" | "pending" | "neutral";

export const checkStatusOf = (entry: Json): CheckStatus => {
  const conclusion = field(entry, "conclusion");
  const state = field(entry, "state");
  if (checkIsFailure(conclusion, state)) return "failing";
  if (conclusion === "SUCCESS" || state === "SUCCESS") return "passing";
  if (["NEUTRAL", "SKIPPED", "CANCELLED", "STALE"].includes(conclusion)) return "neutral";
  return "pending";
};

/** "N/M checks passed": passed = not failing, not in flight and not cancelled, as the rollup reads. */
export const checksCounts = (
  rollup: unknown,
): { readonly passed: number; readonly total: number } => {
  const entries = latestAttempts(rollup);
  const passed = entries.filter(
    (e) =>
      ["passing", "neutral"].includes(checkStatusOf(e)) && field(e, "conclusion") !== "CANCELLED",
  ).length;
  return { passed, total: entries.length };
};

export type CheckPhase = "queued" | "running" | "completed";

export interface PrCheck {
  readonly name: string;
  readonly status: CheckStatus;
  readonly link: string;
  /** The GitHub Actions run behind the check, when its link names one. */
  readonly runId?: string;
  /** GitHub's raw conclusion (SUCCESS, FAILURE, CANCELLED, …); absent until the check completes. */
  readonly conclusion?: string;
  readonly phase?: CheckPhase;
  /** ISO-8601. */
  readonly startedAt?: string;
  /** ISO-8601. */
  readonly completedAt?: string;
  /** Branch protection requires it; absent when no check of the PR is marked required. */
  readonly required?: boolean;
}

/** The Actions run id in a check link such as `…/actions/runs/<id>/job/<job>`. */
export const actionsRunId = (link: string): string | undefined =>
  /\/actions\/runs\/(\d+)/.exec(link)?.[1];

const checkPhaseOf = (entry: Json): CheckPhase => {
  const status = field(entry, "status");
  if (status === "COMPLETED") return "completed";
  if (status === "IN_PROGRESS") return "running";
  if (status !== "") return "queued";
  const state = field(entry, "state");
  return state === "PENDING" || state === "EXPECTED" ? "queued" : "completed";
};

/** The checks of `rollup`'s latest attempts, as `latestAttempts` picks them. */
export const checkRuns = (rollup: unknown): Array<PrCheck> => {
  const entries = latestAttempts(rollup);
  const marked = entries.some((entry) => entry["isRequired"] === true);
  return entries.map((entry) => {
    const link = str(entry, "detailsUrl") || str(entry, "targetUrl");
    const runId = actionsRunId(link);
    const conclusion = optionalStr(entry, "conclusion");
    const startedAt = optionalStr(entry, "startedAt");
    const completedAt = optionalStr(entry, "completedAt");
    return {
      name: str(entry, "name") || str(entry, "context"),
      status: checkStatusOf(entry),
      link,
      phase: checkPhaseOf(entry),
      ...(runId === undefined ? {} : { runId }),
      ...(conclusion === undefined ? {} : { conclusion }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(completedAt === undefined ? {} : { completedAt }),
      ...(marked && typeof entry["isRequired"] === "boolean"
        ? { required: entry["isRequired"] }
        : {}),
    };
  });
};

/**
 * A row `checkRuns` reads back as `check`: the detail view rolls up the checks GraphQL listed by
 * run, which `gh pr view --json` can't tell apart.
 */
export const checkRow = (check: PrCheck): Json => {
  const common = {
    name: check.name,
    detailsUrl: check.link,
    ...(check.startedAt === undefined ? {} : { startedAt: check.startedAt }),
    ...(check.completedAt === undefined ? {} : { completedAt: check.completedAt }),
    ...(check.required === undefined ? {} : { isRequired: check.required }),
  };
  if (check.conclusion !== undefined || check.phase === "running")
    return {
      ...common,
      status:
        check.phase === "running"
          ? "IN_PROGRESS"
          : check.phase === "queued"
            ? "QUEUED"
            : "COMPLETED",
      ...(check.conclusion === undefined ? {} : { conclusion: check.conclusion }),
    };
  const state = { passing: "SUCCESS", failing: "FAILURE", pending: "PENDING", neutral: "SUCCESS" };
  return { ...common, state: state[check.status] };
};
