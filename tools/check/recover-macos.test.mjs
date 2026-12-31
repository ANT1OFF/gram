import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

const workflow = (name) =>
  readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), "utf8");
const recovery = workflow("recover-macos");
const script = recovery.split("node <<'JS'\n")[1].split("\n          JS")[0];
const repo = "example/app";
const path = "actions/runs/11";
const unassigned = {
  id: 13,
  run_attempt: 1,
  name: "macos tests 2/3",
  conclusion: "cancelled",
  runner_id: 0,
  runner_name: "",
  steps: [],
};
const qualification = {
  name: "qualification",
  runner_id: 14,
  run_attempt: 1,
  conclusion: "failure",
  steps: [{ name: "Run node tools/qualify-ci.mjs", conclusion: "failure" }],
};

function replay({
  run = {},
  current = {},
  pr = {},
  head = "abc",
  jobs = [unassigned, qualification],
  total = jobs.length,
  annotations = ["The job was not acquired by Runner of type hosted even after multiple attempts"],
} = {}) {
  const active = {
    run_attempt: 1,
    status: "completed",
    conclusion: "failure",
    path: ".github/workflows/check.yml",
    head_repository: { full_name: repo },
    event: "pull_request",
    head_sha: "abc",
    pull_requests: [{ number: 5 }],
    ...run,
  };
  const writes = [];
  let reads = 0;
  function execFileSync(tool, [command, url, ...args]) {
    expect([tool, command]).toEqual(["gh", "api"]);
    expect(url.startsWith("repos/" + repo + "/")).toBe(true);
    const route = url.slice(("repos/" + repo + "/").length);
    if (args.length) return writes.push([route, ...args]);
    if (route === path) return JSON.stringify(reads++ ? { ...active, ...current } : active);
    if (route === path + "/attempts/1/jobs?per_page=100")
      return JSON.stringify({ jobs, total_count: total });
    if (route === "pulls/5")
      return JSON.stringify({
        state: "open",
        head: { sha: "abc", repo: { full_name: repo } },
        ...pr,
      });
    if (route === "commits/main") return JSON.stringify({ sha: head });
    if (route === "check-runs/13/annotations?per_page=100")
      return JSON.stringify(
        annotations.map((message) => ({ message, annotation_level: "failure" })),
      );
    throw new Error(route);
  }
  runInNewContext(script, {
    require(name) {
      expect(name).toBe("node:child_process");
      return { execFileSync };
    },
    process: { env: { GITHUB_REPOSITORY: repo, RUN_ID: "11" } },
  });
  return writes;
}

it("only requests a failed-job rerun on a current PR or scheduled main", () => {
  const request = [[path + "/rerun-failed-jobs", "--method", "POST"]];
  expect(replay()).toEqual(request);
  const run = { event: "schedule", head_branch: "main" };
  expect(replay({ run, jobs: [{ ...unassigned, name: "macos package" }, qualification] })).toEqual(
    request,
  );
  expect(replay({ run, head: "newer" })).toEqual([]);
});

it("leaves stale results, real failures, partial evidence and earlier retries alone", () => {
  for (const options of [
    { run: { event: "push" } },
    { run: { event: "workflow_dispatch" } },
    { run: { conclusion: "cancelled" } },
    { run: { run_attempt: 2 } },
    { current: { run_attempt: 2 } },
    { current: { status: "queued" } },
    { run: { head_repository: { full_name: "someone/fork" } } },
    { run: { pull_requests: [] } },
    { pr: { state: "closed" } },
    { pr: { head: { sha: "different", repo: { full_name: repo } } } },
    { total: 4 },
    { annotations: [] },
    { annotations: ["Timed out"] },
    { jobs: [qualification] },
    { jobs: [unassigned, { ...qualification, runner_id: 0 }] },
    {
      jobs: [
        unassigned,
        {
          ...qualification,
          steps: [...qualification.steps, { name: "cleanup", conclusion: "failure" }],
        },
      ],
    },
    { jobs: [unassigned] },
    { jobs: [unassigned, { ...qualification, steps: [] }] },
    ...[
      { runner_name: "hosted" },
      { runner_id: 18 },
      { steps: [{ name: "test" }] },
      { conclusion: "failure" },
      { name: "linux package" },
    ].map((change) => ({ jobs: [unassigned, { ...unassigned, ...change }, qualification] })),
  ])
    expect(replay(options)).toEqual([]);
});

it("runs only the trusted workflow script and never displaces a fresh push with a retry", () => {
  expect(recovery).not.toContain("uses:");
  expect(workflow("check")).toContain(
    "github.run_attempt > 1 && format('-retry-{0}', github.run_id)",
  );
  expect(recovery).toContain("github.ref == 'refs/heads/main'");
  expect(recovery).toContain("vars.GRAM_MACOS_RECOVERY != 'off'");
  expect(recovery).toContain(
    "github.run_attempt == 1 && github.event.workflow_run.run_attempt == 1",
  );
  expect(recovery).toContain(
    "github.event.workflow_run.head_repository.full_name == github.repository",
  );
  expect(workflow("check")).toContain(
    "cancel-in-progress: ${{ github.event_name == 'pull_request' && github.run_attempt == 1 }}",
  );
});
