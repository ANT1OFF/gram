import { mergePolicyReady, prChecksStamp } from "@gram/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  actionsRunId,
  checkRow,
  checkRuns,
  checksCounts,
  checkStatusOf,
  requiredRollupStatus,
  rollupStatus,
} from "./pr-checks.ts";
import { buildPrDetail, buildPrStatus, parsePrChecks, type PrInputs, reshapePrNode } from "./pr.ts";
import { Proc, type ProcShape } from "./proc.ts";

type Json = Record<string, unknown>;

/** No git or gh answers: a badge built from the node alone. */
const noGit: ProcShape = {
  run: () => Effect.succeed({ status: 1, stdout: "", stderr: "", truncated: false }),
};
const release: PrInputs = {
  workTree: "/tmp",
  branch: "release",
  localTip: "deadbeef",
  remoteTip: "",
  repo: "acme/web",
};

describe("check rollups", () => {
  it("is none when empty and passing when all succeeded", () => {
    expect(rollupStatus(null)).toBe("none");
    expect(rollupStatus([])).toBe("none");
    expect(
      rollupStatus([
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { state: "SUCCESS" },
        { status: "COMPLETED", conclusion: "SKIPPED" },
      ]),
    ).toBe("passing");
  });

  it("fails over pending, and pending over passing", () => {
    expect(
      rollupStatus([{ status: "IN_PROGRESS" }, { status: "COMPLETED", conclusion: "FAILURE" }]),
    ).toBe("failing");
    expect(rollupStatus([{ state: "ERROR" }])).toBe("failing");
    expect(
      rollupStatus([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "QUEUED" }]),
    ).toBe("pending");
    expect(rollupStatus([{ state: "PENDING" }])).toBe("pending");
  });

  it("treats cancelled and stale as neutral, not failing", () => {
    expect(checkStatusOf({ status: "COMPLETED", conclusion: "CANCELLED" })).toBe("neutral");
    expect(checkStatusOf({ status: "COMPLETED", conclusion: "STALE" })).toBe("neutral");
    const r = [
      { status: "COMPLETED", conclusion: "SUCCESS" },
      { status: "COMPLETED", conclusion: "CANCELLED" },
      { status: "COMPLETED", conclusion: "STALE" },
    ];
    // A cancelled check nothing replaced waits on a rerun; it is not a pass.
    expect(rollupStatus(r)).toBe("pending");
    expect(rollupStatus([r[0], r[2]])).toBe("passing");
    expect(checksCounts(r)).toEqual({ passed: 2, total: 3 });
    expect(
      rollupStatus([{ status: "COMPLETED", conclusion: "CANCELLED" }, { status: "IN_PROGRESS" }]),
    ).toBe("pending");
    for (const conclusion of ["TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"]) {
      expect(rollupStatus([{ status: "COMPLETED", conclusion }])).toBe("failing");
    }
  });

  it("rolls up the required checks, or says nothing when none is marked required", () => {
    const macos = { status: "COMPLETED", conclusion: "SUCCESS", isRequired: true };
    const windows = { status: "COMPLETED", conclusion: "FAILURE", isRequired: false };
    expect(rollupStatus([macos, windows])).toBe("failing");
    expect(requiredRollupStatus([macos, windows])).toBe("passing");
    expect(requiredRollupStatus([macos, { status: "IN_PROGRESS", isRequired: false }])).toBe(
      "passing",
    );
    expect(requiredRollupStatus([{ ...macos, conclusion: "FAILURE" }, windows])).toBe("failing");
    // REST, or GitHub unable to say: every check counts, as before.
    expect(requiredRollupStatus([{ ...windows, isRequired: undefined }])).toBeUndefined();
    expect(requiredRollupStatus([windows])).toBeUndefined();
    expect(requiredRollupStatus(null)).toBeUndefined();
  });

  it("marks each check required or not, only when some check is", () => {
    const rows = [
      { name: "CI Gate", status: "COMPLETED", conclusion: "SUCCESS", isRequired: true },
      { name: "check (windows)", status: "COMPLETED", conclusion: "FAILURE", isRequired: false },
    ];
    expect(checkRuns(rows).map((run) => run.required)).toEqual([true, false]);
    expect(checkRuns([rows[1]]).map((run) => run.required)).toEqual([undefined]);
  });

  it("counts and normalises check rows", () => {
    expect(checksCounts(null)).toEqual({ passed: 0, total: 0 });
    expect(
      checksCounts([
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { state: "SUCCESS" },
        { status: "COMPLETED", conclusion: "SKIPPED" },
        { status: "COMPLETED", conclusion: "FAILURE" },
        { status: "IN_PROGRESS" },
      ]),
    ).toEqual({ passed: 3, total: 5 });
    expect(
      checkRuns([
        { name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "u1" },
        { context: "ci/lint", state: "FAILURE", targetUrl: "u2" },
      ]),
    ).toEqual([
      { name: "build", status: "passing", link: "u1", phase: "completed", conclusion: "SUCCESS" },
      { name: "ci/lint", status: "failing", link: "u2", phase: "completed" },
    ]);
  });

  it("reads each check's Actions run, phase, conclusion and timings", () => {
    const run = "https://github.com/acme/web/actions/runs/4242/job/7";
    expect(
      checkRuns([
        {
          name: "test",
          status: "COMPLETED",
          conclusion: "CANCELLED",
          detailsUrl: run,
          startedAt: "2026-09-16T10:00:00Z",
          completedAt: "2026-09-16T10:00:20Z",
        },
        { name: "e2e", status: "IN_PROGRESS", detailsUrl: run, startedAt: "2026-09-16T10:01:00Z" },
        { name: "deploy", status: "QUEUED", detailsUrl: run },
        { context: "ci/external", state: "PENDING", targetUrl: "https://ci.example/1" },
      ]),
    ).toEqual([
      {
        name: "test",
        status: "neutral",
        link: run,
        phase: "completed",
        runId: "4242",
        conclusion: "CANCELLED",
        startedAt: "2026-09-16T10:00:00Z",
        completedAt: "2026-09-16T10:00:20Z",
      },
      {
        name: "e2e",
        status: "pending",
        link: run,
        phase: "running",
        runId: "4242",
        startedAt: "2026-09-16T10:01:00Z",
      },
      { name: "deploy", status: "pending", link: run, phase: "queued", runId: "4242" },
      { name: "ci/external", status: "pending", link: "https://ci.example/1", phase: "queued" },
    ]);
    expect(actionsRunId("https://ci.example/1")).toBeUndefined();
  });
});

// Shaped like a release PR whose first run was cancelled when it was marked ready: the
// cancelled run left a failed job and jobs whose matrix names never expanded.
const workflow = { databaseId: 77 };
interface JobOptions {
  readonly required?: boolean;
  readonly status?: string;
  readonly suite?: string;
  readonly event?: string;
  readonly workflowId?: number;
}
const job = (
  run: number,
  name: string,
  conclusion: string | null,
  options: JobOptions = {},
): Json => ({
  __typename: "CheckRun",
  name,
  status: options.status ?? "COMPLETED",
  ...(conclusion === null ? {} : { conclusion }),
  isRequired: options.required ?? false,
  detailsUrl: `https://github.com/acme/web/actions/runs/4600${run}/job/1`,
  checkSuite: {
    status: options.suite ?? "COMPLETED",
    workflowRun: {
      runNumber: run,
      event: options.event ?? "pull_request",
      workflow: { databaseId: options.workflowId ?? workflow.databaseId },
    },
  },
});
const cancelledRun = [
  job(11, "classify", "CANCELLED"),
  job(11, "check tests ${{ matrix.shard }}/2", "CANCELLED"),
  job(11, "macos tests ${{ matrix.shard }}/3", "CANCELLED"),
  job(11, "qualification", "FAILURE", { required: true }),
];
const newerRun = (qualification: string) => [
  job(12, "classify", "SUCCESS"),
  job(12, "check tests 1/2", "SUCCESS"),
  job(12, "check tests 2/2", "SUCCESS"),
  job(12, "macos tests 1/3", "SUCCESS"),
  job(12, "qualification", qualification, { required: true }),
];
const otherWorkflow = job(5, "scaffold", "SUCCESS", { required: true, workflowId: 78 });
const badge = (nodes: ReadonlyArray<Json>) => {
  const node = reshapePrNode({
    number: 5,
    state: "OPEN",
    isCrossRepository: false,
    isDraft: false,
    headRefOid: "deadbeef",
    mergeStateStatus: "CLEAN",
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] },
  });
  return buildPrStatus([node], release).pipe(Effect.provideService(Proc, noGit));
};
const checksBody = (nodes: ReadonlyArray<Json>) => ({
  data: {
    repository: {
      pullRequest: {
        commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes } } } }] },
      },
    },
  },
});

/** A row as `gh pr view --json statusCheckRollup` prints it: the workflow's name and run link. */
const restRow = ({ checkSuite: _, isRequired: __, ...row }: Json): Json => ({
  ...row,
  workflowName: "Application checks",
});

describe("a workflow run a newer run on the same head superseded", () => {
  it.effect("reads as passing and the merge gate holds nothing", () =>
    Effect.gen(function* () {
      const status = yield* badge([...cancelledRun, ...newerRun("SUCCESS"), otherWorkflow]);
      expect(status).toMatchObject({
        checks: "passing",
        requiredChecks: "passing",
        mergeState: "CLEAN",
      });
      expect(mergePolicyReady(status!, "solo")).toBe(true);
    }),
  );

  it.effect("still fails when the latest run genuinely failed", () =>
    Effect.gen(function* () {
      const status = yield* badge([...cancelledRun, ...newerRun("FAILURE"), otherWorkflow]);
      expect(status).toMatchObject({ checks: "failing", requiredChecks: "failing" });
      expect(mergePolicyReady(status!, "solo")).toBe(false);
    }),
  );

  it.effect("keeps a required check waiting until the newer run reports it", () =>
    Effect.gen(function* () {
      // The newer run has started only an optional setup job: its required check isn't listed yet.
      const setup = job(12, "classify", null, { status: "IN_PROGRESS", suite: "IN_PROGRESS" });
      const early = yield* badge([...cancelledRun, setup, otherWorkflow]);
      expect(early).toMatchObject({ checks: "pending", requiredChecks: "pending" });
      expect(mergePolicyReady(early!, "solo")).toBe(false);
      const queued = job(12, "qualification", null, {
        required: true,
        status: "QUEUED",
        suite: "IN_PROGRESS",
      });
      const listed = yield* badge([...cancelledRun, setup, queued, otherWorkflow]);
      expect(listed).toMatchObject({ checks: "pending", requiredChecks: "pending" });
      expect(mergePolicyReady(listed!, "solo")).toBe(false);
    }),
  );

  it.effect("a cancelled run nothing replaced is not a pass", () =>
    Effect.gen(function* () {
      const sole = job(11, "qualification", "CANCELLED", { required: true });
      const status = yield* badge([sole, otherWorkflow]);
      expect(status).toMatchObject({ checks: "pending", requiredChecks: "pending" });
      expect(mergePolicyReady(status!, "solo")).toBe(false);
      expect(checksCounts([sole, otherWorkflow])).toEqual({ passed: 1, total: 2 });
    }),
  );

  it("drops them from the check list and counts", () => {
    const rows = [...cancelledRun, ...newerRun("SUCCESS"), otherWorkflow];
    expect(checksCounts(rows)).toEqual({ passed: 6, total: 6 });
    expect(checkRuns(rows).map((run) => run.name)).not.toContain(
      "check tests ${{ matrix.shard }}/2",
    );
    // A run of another workflow or event, or a check outside Actions, is never an older attempt.
    const push = job(10, "qualification", "FAILURE", { event: "push" });
    expect(rollupStatus([...newerRun("SUCCESS"), push])).toBe("failing");
    const sameName = job(3, "qualification", "FAILURE", { workflowId: 79 });
    expect(rollupStatus([...newerRun("SUCCESS"), sameName])).toBe("failing");
    expect(rollupStatus([...newerRun("SUCCESS"), { context: "ci/lint", state: "FAILURE" }])).toBe(
      "failing",
    );
  });

  it("the detail view rolls up GraphQL's checks, as gh --json can't tell runs apart", () => {
    const nodes = [
      ...cancelledRun,
      ...newerRun("SUCCESS"),
      otherWorkflow,
      { __typename: "StatusContext", context: "ci/lint", state: "PENDING", targetUrl: "u" },
    ];
    const rest = nodes.map((row) => (row["checkSuite"] === undefined ? row : restRow(row)));
    // On its own the gh --json rollup keeps every run: no name says which run replaced which.
    expect(rollupStatus(rest)).toBe("failing");
    const checks = parsePrChecks(checksBody(nodes))!;
    expect(checkRuns(checks.map(checkRow))).toEqual(checks);
    const detail = buildPrDetail({ statusCheckRollup: checks.map(checkRow) }, [], undefined);
    expect(detail).toMatchObject({ checks: "pending", checksPassed: 6, checksTotal: 7 });
  });
});

// Shaped like a PR whose e2e shard failed while its macOS jobs still ran, and the failed jobs were
// then rerun: a rerun is a new attempt of the same run, so the same run number.
const shard = (conclusion: string | null, suite: string, status = "COMPLETED") =>
  job(30, "e2e 2/8", conclusion, { suite, status });
const macos = (conclusion: string | null, suite: string, status = "COMPLETED") =>
  job(30, "macos tests 2/3", conclusion, { suite, status });

describe("a failed run, its finish and its rerun", () => {
  it.effect("says a failed run is still going until it finishes, then that it is done", () =>
    Effect.gen(function* () {
      const going = yield* badge([
        shard("FAILURE", "IN_PROGRESS"),
        macos(null, "IN_PROGRESS", "IN_PROGRESS"),
      ]);
      expect(going).toMatchObject({ checks: "failing", failedRunInProgress: true });

      const done = yield* badge([
        shard("FAILURE", "COMPLETED"),
        macos("SUCCESS", "COMPLETED"),
        job(30, "qualification", "FAILURE"),
      ]);
      expect(done?.checks).toBe("failing");
      expect(done?.failedRunInProgress).toBeUndefined();
      // The finished run's checks are read again rather than served from the read made mid-run.
      expect(prChecksStamp(done!)).not.toBe(prChecksStamp(going!));
    }),
  );

  it.effect("reads a rerun attempt as pending, then as its outcome", () =>
    Effect.gen(function* () {
      const rerunning = yield* badge([
        shard(null, "IN_PROGRESS", "QUEUED"),
        macos("SUCCESS", "IN_PROGRESS"),
      ]);
      expect(rerunning?.checks).toBe("pending");
      expect(rerunning?.failedRunInProgress).toBeUndefined();

      const passed = yield* badge([shard("SUCCESS", "COMPLETED"), macos("SUCCESS", "COMPLETED")]);
      expect(passed?.checks).toBe("passing");
    }),
  );

  it.effect("never holds a failure outside Actions, which has no run to finish", () =>
    Effect.gen(function* () {
      const status = yield* badge([
        { __typename: "StatusContext", context: "deploy", state: "FAILURE" },
        macos(null, "IN_PROGRESS", "IN_PROGRESS"),
      ]);
      expect(status?.checks).toBe("failing");
      expect(status?.failedRunInProgress).toBeUndefined();
    }),
  );
});
