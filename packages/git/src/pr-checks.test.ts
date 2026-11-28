import { mergePolicyReady } from "@gram/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  actionsRunId,
  checkRuns,
  checksCounts,
  checkStatusOf,
  requiredRollupStatus,
  rollupStatus,
} from "./pr-checks.ts";
import { buildPrDetail, buildPrStatus, type PrInputs, reshapePrNode, withRequired } from "./pr.ts";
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
    expect(checksCounts(r)).toEqual({ passed: 3, total: 3 });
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
    const view = rows.map((row) => ({ ...row, isRequired: undefined }));
    expect(checkRuns(withRequired(view, checkRuns(rows))).map((run) => run.required)).toEqual([
      true,
      false,
    ]);
    expect(withRequired(view, [])).toBe(view);
    // A check the lookup didn't see is left unmarked, not called optional.
    const added = [...view, { name: "new gate", status: "COMPLETED", conclusion: "FAILURE" }];
    expect(checkRuns(withRequired(added, checkRuns(rows))).map((run) => run.required)).toEqual([
      true,
      false,
      undefined,
    ]);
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
const job = (run: number, name: string, conclusion: string, isRequired = false): Json => ({
  __typename: "CheckRun",
  name,
  status: "COMPLETED",
  conclusion,
  isRequired,
  detailsUrl: `https://github.com/acme/web/actions/runs/${run}/job/1`,
  checkSuite: { workflowRun: { databaseId: run, event: "pull_request", workflow } },
});
const cancelledRun = [
  job(1001, "classify", "CANCELLED"),
  job(1001, "check tests ${{ matrix.shard }}/2", "CANCELLED"),
  job(1001, "macos tests ${{ matrix.shard }}/3", "CANCELLED"),
  job(1001, "qualification", "FAILURE", true),
];
const newerRun = (qualification: string) => [
  job(1002, "classify", "SUCCESS"),
  job(1002, "check tests 1/2", "SUCCESS"),
  job(1002, "check tests 2/2", "SUCCESS"),
  job(1002, "macos tests 1/3", "SUCCESS"),
  job(1002, "qualification", qualification, true),
];
const otherWorkflow = {
  ...job(990, "scaffold", "SUCCESS"),
  checkSuite: {
    workflowRun: { databaseId: 990, event: "pull_request", workflow: { databaseId: 78 } },
  },
};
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

  it.effect("a cancelled run nothing replaced is not a pass", () =>
    Effect.gen(function* () {
      const cancelled = cancelledRun.filter((entry) => entry["name"] !== "qualification");
      const status = yield* badge([...cancelled, otherWorkflow]);
      expect(status?.checks).toBe("pending");
      expect(mergePolicyReady(status!, "solo")).toBe(false);
    }),
  );

  it("drops them from the check list and counts, on the gh --json shape too", () => {
    const rest = [...cancelledRun, ...newerRun("SUCCESS")].map(restRow);
    expect(rollupStatus(rest)).toBe("passing");
    expect(checksCounts(rest)).toEqual({ passed: 5, total: 5 });
    expect(checkRuns(rest).map((run) => run.name)).not.toContain(
      "check tests ${{ matrix.shard }}/2",
    );
    expect(buildPrDetail({ statusCheckRollup: rest }, [], undefined).checks).toBe("passing");
    expect(rollupStatus([...cancelledRun, ...newerRun("FAILURE")].map(restRow))).toBe("failing");
    // A run of another event, or a check outside Actions, is never taken for an older attempt.
    const push = {
      ...job(1000, "qualification", "FAILURE"),
      checkSuite: { workflowRun: { databaseId: 1000, event: "push", workflow } },
    };
    expect(rollupStatus([...newerRun("SUCCESS"), push])).toBe("failing");
    expect(rollupStatus([...newerRun("SUCCESS"), { context: "ci/lint", state: "FAILURE" }])).toBe(
      "failing",
    );
  });
});
