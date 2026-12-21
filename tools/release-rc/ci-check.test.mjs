import { describe, expect, it } from "vitest";

import {
  CHECK_WORKFLOW,
  CheckRunRefused,
  checkRunState,
  describeCheckRun,
  findCheckRun,
  pickCheckRun,
  waitForCheckRun,
} from "./ci-check.mjs";

const SHA = "a".repeat(40);
const TREE = "c".repeat(40);
/** The commit a manual run ran on: another commit than the release's, with the same tree. */
const BRANCH_SHA = "d".repeat(40);
const REPO = "ANT1OFF/gram";
const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
const done = (name, conclusion = "success") => ({ name, status: "completed", conclusion });
const running = (name) => ({ name, status: "in_progress", conclusion: "" });

/** The check lanes of a main push run as check.yml names them. */
const LANES = [
  "check static",
  "check tests 1/2",
  "check tests 2/2",
  "macos tests 1/3",
  "macos tests 2/3",
  "macos tests 3/3",
];
/** A main push run whose check lanes passed while an e2e shard still runs. */
const view = (over = {}) => ({
  databaseId: 501,
  event: "push",
  headBranch: "main",
  headSha: SHA,
  workflowDatabaseId: 3,
  status: "in_progress",
  conclusion: "",
  attempt: 1,
  url: `https://github.com/${REPO}/actions/runs/501`,
  jobs: [done("classify"), ...LANES.map((name) => done(name)), running("e2e 4/8")],
  ...over,
});
/** The same run concluded success: every job passed, the docs-only lane skipped as on any push. */
const ALL = [
  done("classify"),
  done("docs", "skipped"),
  ...LANES.map((name) => done(name)),
  done("e2e 4/8"),
  done("macos package"),
  done("qualification"),
];
const finished = (over = {}) =>
  view({ status: "completed", conclusion: "success", jobs: ALL, ...over });

describe("main's check run as the release check", () => {
  it("takes the newest push run on main at the commit", () => {
    const list = [
      { databaseId: 9, event: "push", headBranch: "main", headSha: SHA },
      { databaseId: 12, event: "push", headBranch: "main", headSha: SHA },
      { databaseId: 13, event: "pull_request", headBranch: "main", headSha: SHA },
      { databaseId: 14, event: "push", headBranch: "main", headSha: "b".repeat(40) },
      { databaseId: 15, event: "push", headBranch: "feat/x", headSha: SHA },
    ];
    expect(pickCheckRun(list, SHA).databaseId).toBe(12);
    expect(pickCheckRun([], SHA)).toBeUndefined();
  });

  it("passes only once the run concluded success, recording every job's result", () => {
    const state = checkRunState(finished(), { sha: SHA, workflowId: 3 });
    expect(state.problems).toEqual([]);
    expect(state.pending).toEqual([]);
    expect(state.jobs).toEqual(ALL.map(({ name, conclusion }) => ({ name, conclusion })));
  });

  it("waits while any job runs, though the check lanes passed, and for jobs not created yet", () => {
    expect(checkRunState(view(), { sha: SHA, workflowId: 3 })).toEqual({
      problems: [],
      pending: ["e2e 4/8"],
      jobs: [],
    });
    // Every job listed so far done, but the run not: more jobs are to come.
    const early = view({ jobs: [done("classify"), done("check static")] });
    expect(checkRunState(early, { sha: SHA, workflowId: 3 })).toEqual({
      problems: [],
      pending: ["the run", "check tests", "macos tests"],
      jobs: [],
    });
  });

  it("refuses another commit, event, branch or workflow", () => {
    for (const [over, problem] of [
      [{ headSha: "b".repeat(40) }, /ran at b{40}/],
      [{ event: "pull_request" }, /pull_request run/],
      [{ headBranch: "release" }, /ran on release/],
      [{ workflowDatabaseId: 4 }, new RegExp(`not ${CHECK_WORKFLOW.replaceAll(".", "\\.")}`)],
    ])
      expect(checkRunState(view(over), { sha: SHA, workflowId: 3 }).problems.join("; ")).toMatch(
        problem,
      );
  });

  it("refuses any failed job, a skipped lane, and a shard missing once the run is over", () => {
    const failing = view({ jobs: [...view().jobs, done("e2e 2/8", "failure")] });
    expect(checkRunState(failing, { sha: SHA, workflowId: 3 }).problems).toEqual([
      'its job "e2e 2/8" ended failure',
    ]);
    // A required job that skipped, though the run says success.
    const e2eSkipped = finished({
      jobs: ALL.map((job) => (job.name === "e2e 4/8" ? done(job.name, "skipped") : job)),
    });
    expect(checkRunState(e2eSkipped, { sha: SHA, workflowId: 3 }).problems).toEqual([
      'its job "e2e 4/8" is skipped',
    ]);
    // Only the check lanes, all passed, in a run that didn't conclude success.
    const neutral = view({
      status: "completed",
      conclusion: "neutral",
      jobs: LANES.map((name) => done(name)),
    });
    expect(checkRunState(neutral, { sha: SHA, workflowId: 3 }).problems).toEqual([
      "it ended neutral",
    ]);
    const skipped = view({
      jobs: view().jobs.map((job) =>
        job.name === "macos tests 2/3" ? done(job.name, "skipped") : job,
      ),
    });
    expect(checkRunState(skipped, { sha: SHA, workflowId: 3 }).problems).toEqual([
      'its job "macos tests 2/3" is skipped',
    ]);
    const missing = finished({ jobs: ALL.filter((job) => job.name !== "check tests 2/2") });
    expect(checkRunState(missing, { sha: SHA, workflowId: 3 }).problems).toEqual([
      'its "check tests" shards are check tests 1/2',
    ]);
    const none = finished({ jobs: ALL.filter((job) => !job.name.startsWith("macos tests")) });
    expect(checkRunState(none, { sha: SHA, workflowId: 3 }).problems).toEqual([
      'it has no "macos tests" job',
    ]);
    const renamed = view({ jobs: [...view().jobs, done("check tests (linux) 1/2")] });
    expect(checkRunState(renamed, { sha: SHA, workflowId: 3 }).problems[0]).toMatch(
      /"check tests" jobs are named/,
    );
  });
});

/** What findCheckRun returns for main's push run 501. */
const PUSH = {
  workflowId: 3,
  runId: 501,
  url: `https://github.com/${REPO}/actions/runs/501`,
  event: "push",
  branch: "main",
  runCommit: SHA,
  tree: TREE,
};

/**
 * A synthetic gh answering for check.yml, its push runs and the views of a run, look after look;
 * and for its manual runs (`manual`), each one's view (`manualViews`, by id) and commit's tree.
 */
function fakeGh({
  list = [{ databaseId: 501 }],
  views = [view()],
  manual = [],
  manualViews = {},
  trees = { [BRANCH_SHA]: TREE },
} = {}) {
  const calls = [];
  let look = 0;
  const run = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "api" && args[1] === `repos/${REPO}/actions/workflows/check.yml`)
      return ok({ id: 3, path: CHECK_WORKFLOW });
    if (args[0] === "run" && args[1] === "list")
      return ok(
        list.map((entry) => ({ event: "push", headBranch: "main", headSha: SHA, ...entry })),
      );
    if (
      args[0] === "api" &&
      args[1] === `repos/${REPO}/actions/workflows/3/runs?event=workflow_dispatch&per_page=100`
    )
      return ok({ total_count: manual.length, workflow_runs: manual });
    const commit = /^repos\/ANT1OFF\/gram\/git\/commits\/(\w+)$/.exec(args[1])?.[1];
    if (args[0] === "api" && commit) return ok({ sha: commit, tree: { sha: trees[commit] } });
    if (args[0] === "run" && args[1] === "view" && manualViews[args[2]])
      return ok(manualViews[args[2]]);
    if (args[0] === "run" && args[1] === "view")
      return ok(views[Math.min(look++, views.length - 1)]);
    return { status: 99, stdout: "", stderr: `unexpected gh ${args.join(" ")}` };
  };
  return { run, calls };
}

describe("finding and waiting for main's check run", () => {
  it("finds the run by the exact commit, or nothing", () => {
    const gh = fakeGh();
    expect(findCheckRun({ gh: gh.run, repo: REPO, sha: SHA, tree: TREE })).toEqual(PUSH);
    expect(gh.calls[1]).toMatch(
      new RegExp(
        `^run list --repo ${REPO} --workflow check.yml --event push --branch main --commit ${SHA} `,
      ),
    );
    expect(
      findCheckRun({ gh: fakeGh({ list: [] }).run, repo: REPO, sha: SHA, tree: TREE }),
    ).toBeUndefined();
  });

  it("stops at once on a run that already failed", () => {
    const gh = fakeGh({
      views: [view({ jobs: [done("check tests 1/2", "failure")] })],
    });
    expect(() => findCheckRun({ gh: gh.run, repo: REPO, sha: SHA, tree: TREE })).toThrow(
      /check tests 1\/2" ended failure/,
    );
  });

  it("waits for the whole run, then returns the evidence BUILD-INFO.json records", async () => {
    // The check lanes passing early isn't enough: it waits for the e2e shard and the conclusion.
    const gh = fakeGh({ views: [view(), view(), finished({ attempt: 2 })] });
    const said = [];
    const evidence = await waitForCheckRun(PUSH, {
      gh: gh.run,
      repo: REPO,
      sha: SHA,
      say: (line) => said.push(line),
      sleep: async () => {},
    });
    expect(evidence).toEqual({
      workflow: CHECK_WORKFLOW,
      runId: 501,
      runAttempt: 2,
      url: `https://github.com/${REPO}/actions/runs/501`,
      event: "push",
      branch: "main",
      runCommit: SHA,
      tree: TREE,
      sourceCommit: SHA,
      conclusion: "success",
      jobs: ALL.map(({ name, conclusion }) => ({ name, conclusion })),
    });
    expect(gh.calls.filter((call) => call.startsWith("run view"))).toHaveLength(3);
    expect(said).toEqual(["  waiting for main's check run: e2e 4/8"]);
    expect(describeCheckRun(evidence)).toBe(
      `main CI run 501 (attempt 2) concluded success at ${SHA.slice(0, 12)}: 10 jobs passed, check static, 2 check tests and 3 macos tests shards among them`,
    );
  });

  it("stops when a job fails while waiting, or the run runs out of time", async () => {
    const failing = fakeGh({
      views: [
        view({ jobs: [running("check static")] }),
        view({ jobs: [done("macos tests 3/3", "cancelled")] }),
      ],
    });
    await expect(
      waitForCheckRun(PUSH, { gh: failing.run, repo: REPO, sha: SHA, sleep: async () => {} }),
    ).rejects.toThrow(/macos tests 3\/3" ended cancelled/);
    let clock = 0;
    await expect(
      waitForCheckRun(PUSH, {
        gh: fakeGh({ views: [view({ jobs: [running("check static")] })] }).run,
        repo: REPO,
        sha: SHA,
        sleep: async () => {},
        now: () => (clock += 1000),
        finishMs: 5000,
      }),
    ).rejects.toThrow(/still runs check static/);
  });
});

/** A manual run as GitHub's listing has it, and its finished view. */
const manualRun = (id, over = {}) => ({
  id,
  event: "workflow_dispatch",
  head_branch: "perf/x",
  head_sha: BRANCH_SHA,
  head_commit: { id: BRANCH_SHA, tree_id: TREE },
  repository: { full_name: REPO },
  head_repository: { full_name: REPO },
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  ...over,
});
const manualView = (id, over = {}) =>
  finished({
    databaseId: id,
    event: "workflow_dispatch",
    headBranch: "perf/x",
    headSha: BRANCH_SHA,
    url: `https://github.com/${REPO}/actions/runs/${id}`,
    ...over,
  });
const MANUAL = {
  workflowId: 3,
  runId: 601,
  url: `https://github.com/${REPO}/actions/runs/601`,
  event: "workflow_dispatch",
  branch: "perf/x",
  runCommit: BRANCH_SHA,
  tree: TREE,
};
/** A finished run's jobs without `name`, or with `name` ended otherwise. */
const without = (name) => ({ jobs: ALL.filter((job) => job.name !== name) });
const ending = (name, conclusion) => ({
  jobs: ALL.map((job) => (job.name === name ? done(name, conclusion) : job)),
});
/** findCheckRun against a synthetic gh with no push run: what it found and what it said. */
const lookup = (options) => {
  const gh = fakeGh({ list: [], ...options });
  const said = [];
  const say = (line) => said.push(line);
  const found = findCheckRun({ gh: gh.run, repo: REPO, sha: SHA, tree: TREE, say });
  return { found, said: said.join("\n"), calls: gh.calls };
};

describe("a manual check run on the release commit's tree", () => {
  it("is accepted on an equal tree, and recorded as what it is", async () => {
    const options = { manual: [manualRun(601)], manualViews: { 601: manualView(601) } };
    expect(lookup(options)).toMatchObject({ found: MANUAL, said: "" });
    const evidence = await waitForCheckRun(MANUAL, {
      gh: fakeGh({ manualViews: { 601: manualView(601, { attempt: 2 }) } }).run,
      repo: REPO,
      sha: SHA,
    });
    expect(evidence).toEqual({
      workflow: CHECK_WORKFLOW,
      runId: 601,
      runAttempt: 2,
      url: MANUAL.url,
      event: "workflow_dispatch",
      branch: "perf/x",
      runCommit: BRANCH_SHA,
      tree: TREE,
      sourceCommit: SHA,
      conclusion: "success",
      jobs: ALL.map(({ name, conclusion }) => ({ name, conclusion })),
    });
    expect(describeCheckRun(evidence)).toBe(
      "manual CI run 601 (workflow_dispatch, attempt 2) on `perf/x` concluded success at " +
        "dddddddddddd, whose tree cccccccccccc is release commit aaaaaaaaaaaa's: 10 jobs passed, " +
        "check static, 2 check tests and 3 macos tests shards among them",
    );
  });

  it("gives way to main's push run, passed, running or failed", () => {
    const manual = { manual: [manualRun(601)], manualViews: { 601: manualView(601) } };
    for (const push of [finished(), view()]) {
      const { found, calls } = lookup({ ...manual, list: [{ databaseId: 501 }], views: [push] });
      expect(found).toEqual(PUSH);
      expect(calls.join("\n")).not.toContain("workflow_dispatch");
    }
    const red = view({ jobs: [done("check tests 1/2", "failure")] });
    expect(() => lookup({ ...manual, list: [{ databaseId: 501 }], views: [red] })).toThrow(
      CheckRunRefused,
    );
  });

  it("stands in for the empty push run of a commit that isn't a release commit", () => {
    const list = [{ databaseId: 501, status: "completed", conclusion: "skipped" }];
    const manual = { manual: [manualRun(601)], manualViews: { 601: manualView(601) } };
    expect(lookup({ ...manual, list }).found).toEqual(MANUAL);
    expect(lookup({ list }).found).toBeUndefined();
  });

  it("doesn't get past a failed push run that a newer empty one follows", () => {
    const list = [
      { databaseId: 502, status: "completed", conclusion: "skipped" },
      { databaseId: 501, status: "completed", conclusion: "failure" },
    ];
    const red = finished({ conclusion: "failure", jobs: [done("check tests 1/2", "failure")] });
    const manual = { manual: [manualRun(601)], manualViews: { 601: manualView(601) } };
    expect(() => lookup({ ...manual, list, views: [red] })).toThrow(
      /main's check run .*runs\/501: .*"check tests 1\/2" ended failure/,
    );
  });

  it("is refused on another tree, whatever its branch, by the listing or by its commit", () => {
    const other = manualRun(601, {
      head_branch: "main",
      head_commit: { id: BRANCH_SHA, tree_id: "e".repeat(40) },
    });
    const listed = lookup({ manual: [other], manualViews: { 601: manualView(601) } });
    expect(listed.found).toBeUndefined();
    expect(listed.said).toMatch(/on another tree than c{12}, the newest .*601 \(tree e{12}\)/);
    const lying = lookup({
      manual: [manualRun(601)],
      manualViews: { 601: manualView(601) },
      trees: { [BRANCH_SHA]: "e".repeat(40) },
    });
    expect(lying.found).toBeUndefined();
    expect(lying.said).toMatch(/runs\/601: its commit d{12} has tree e{12}/);
    // Without the release's own tree there is nothing to compare, so nothing is accepted.
    expect(() => findCheckRun({ gh: fakeGh({ list: [] }).run, repo: REPO, sha: SHA })).toThrow(
      /no release tree/,
    );
  });

  it("is refused, saying why, unless it is a finished, whole, passed run of this workflow here", () => {
    for (const [run, seen, why] of [
      [
        {},
        without("macos tests 2/3"),
        /"macos tests" shards are macos tests 1\/3, macos tests 3\/3/,
      ],
      [{}, without("check static"), /it has no "check static" job/],
      [{}, ending("check tests 2/2", "skipped"), /"check tests 2\/2" is skipped/],
      [{}, ending("e2e 4/8", "skipped"), /"e2e 4\/8" is skipped/],
      [{}, { conclusion: "failure", ...ending("e2e 4/8", "failure") }, /"e2e 4\/8" ended failure/],
      [{}, { conclusion: "cancelled" }, /it ended cancelled/],
      [{}, { status: "in_progress", conclusion: "" }, /it still runs the run/],
      [{}, { workflowDatabaseId: 4 }, /it is workflow 4/],
      [{}, { event: "pull_request" }, /it is a pull_request run/],
      [{ event: "pull_request" }, {}, /it is a pull_request run/],
      [{ head_repository: { full_name: "someone/gram" } }, {}, /it ran from someone\/gram/],
      [{ head_repository: null }, {}, /it ran from an unknown repository/],
    ]) {
      const { found, said } = lookup({
        manual: [manualRun(601, run)],
        manualViews: { 601: manualView(601, seen) },
      });
      expect(found).toBeUndefined();
      expect(said).toMatch(/refused the manual run .*runs\/601: /);
      expect(said).toMatch(why);
    }
  });

  it("takes the newest run that passed, past a newer one that didn't", () => {
    const { found, said } = lookup({
      manual: [manualRun(602), manualRun(601), manualRun(600)],
      manualViews: {
        602: manualView(602, { conclusion: "cancelled" }),
        601: manualView(601),
        600: manualView(600),
      },
    });
    expect(found).toEqual(MANUAL);
    expect(said).toMatch(/runs\/602: it ended cancelled/);
  });

  it("must still be that passed run when the evidence is collected", async () => {
    for (const [over, why] of [
      [{ headSha: "e".repeat(40) }, /the manual check run .*601: it ran at e{40}/],
      [{ conclusion: "failure" }, /it ended failure/],
    ])
      await expect(
        waitForCheckRun(MANUAL, {
          gh: fakeGh({ manualViews: { 601: manualView(601, over) } }).run,
          repo: REPO,
          sha: SHA,
        }),
      ).rejects.toThrow(why);
  });
});
