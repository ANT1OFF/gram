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

const workflowRunOf = (
  entry: Json,
): { readonly workflow: string; readonly run: number } | undefined => {
  const workflowRun = record(record(entry["checkSuite"])?.["workflowRun"]);
  if (workflowRun !== undefined) {
    const run = workflowRun["databaseId"];
    const workflowId = record(workflowRun["workflow"])?.["databaseId"];
    if (typeof run !== "number" || typeof workflowId !== "number") return undefined;
    return { workflow: `${workflowId}:${str(workflowRun, "event")}`, run };
  }
  const name = str(entry, "workflowName");
  const run = Number(actionsRunId(str(entry, "detailsUrl")));
  return name === "" || !Number.isSafeInteger(run) ? undefined : { workflow: `name:${name}`, run };
};

/**
 * `rollup` without the checks of a superseded workflow run: GitHub keeps every run's check runs on
 * the head, so a run cancelled when a newer run of the same workflow started (concurrency, a PR
 * marked ready) still lists its failed or never-expanded jobs (`tests ${{ matrix.shard }}/2`). Only
 * the newest run of each workflow counts, as only it can still change; run ids grow over time. A
 * check's run is its `checkSuite.workflowRun` where GraphQL was asked for it, keyed by workflow and
 * event, else the `workflowName` and run link `gh pr view --json` prints. Status contexts and check
 * runs outside Actions always count.
 */
export const latestAttempts = (rollup: unknown): Array<Json> => {
  const entries = arr(rollup);
  const newest = new Map<string, number>();
  for (const entry of entries) {
    const of = workflowRunOf(entry);
    if (of !== undefined && of.run > (newest.get(of.workflow) ?? -1))
      newest.set(of.workflow, of.run);
  }
  if (newest.size === 0) return entries;
  return entries.filter((entry) => {
    const of = workflowRunOf(entry);
    return of === undefined || of.run === newest.get(of.workflow);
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

export type CheckStatus = "passing" | "failing" | "pending" | "neutral";

export const checkStatusOf = (entry: Json): CheckStatus => {
  const conclusion = field(entry, "conclusion");
  const state = field(entry, "state");
  if (checkIsFailure(conclusion, state)) return "failing";
  if (conclusion === "SUCCESS" || state === "SUCCESS") return "passing";
  if (["NEUTRAL", "SKIPPED", "CANCELLED", "STALE"].includes(conclusion)) return "neutral";
  return "pending";
};

/** "N/M checks passed": passed = not failing and not in flight. */
export const checksCounts = (
  rollup: unknown,
): { readonly passed: number; readonly total: number } => {
  const entries = latestAttempts(rollup);
  const passed = entries.filter((e) => ["passing", "neutral"].includes(checkStatusOf(e))).length;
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
