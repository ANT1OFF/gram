// The release check taken from GitHub's CI instead of rerun on this Mac. `release:rc` runs install,
// scaffold, docs, release metadata and static here either way; the Vitest suite is the part
// that took six to eleven minutes on a shared Mac, and a full run of .github/workflows/check.yml
// already ran it on the same code, on Linux and on macOS. Two runs count:
//
// - main's push run at the exact release commit, preferred, and waited for while it runs;
// - else a manual (workflow_dispatch) run in this repository that has already succeeded at a commit
//   whose git tree is the release commit's. Only the tree hashes are compared: equal trees are the
//   same files, check.yml among them, whatever the branch or message.
//
// Either way every job must have succeeded (only the docs-only lane, which neither run selects, may
// skip), `check static` and every shard of `check tests` and `macos tests` among them. Pull request
// runs never count: they can skip lanes. The run, its attempt, commit and tree and each job's
// result go into BUILD-INFO.json; nothing is skipped without that record.
//
// Everything that runs a process takes it as `gh(args) → { status, stdout, stderr }`, so the
// tests drive these against a synthetic `gh`.

import { setTimeout as sleepFor } from "node:timers/promises";

/** The workflow whose runs count. */
export const CHECK_WORKFLOW = ".github/workflows/check.yml";

/**
 * The lanes that stand in for the local check: `check static` and every shard of the two Vitest
 * lanes. A name `<lane> i/n` is a shard; all of 1..n must be there.
 */
export const CHECK_LANES = ["check static", "check tests", "macos tests"];

const RUN_FIELDS = "databaseId,headSha,headBranch,event,status,conclusion,createdAt";
const VIEW_FIELDS =
  "databaseId,headSha,headBranch,event,status,conclusion,url,workflowDatabaseId,attempt,jobs";

/**
 * The jobs a full run may skip: `docs` runs only for a docs-only pull request. Any other job
 * that didn't succeed refuses the run.
 */
export const SKIPPABLE_JOBS = new Set(["docs"]);

/** How long the run may take to finish once release:rc reaches it. */
export const CI_FINISH_MS = 60 * 60_000;
export const CI_POLL_MS = 20_000;

const BAD = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure"]);

/** The check run the release rests on failed, or isn't one: the release must not go on. */
export class CheckRunRefused extends Error {}

const json = (r, what) => {
  if (r.status !== 0) throw new Error(`${what}: ${(r.stderr || r.stdout).trim()}`);
  return JSON.parse(r.stdout);
};

/**
 * The newest push run of `list` (gh run list --json …) on main at `sha`, or undefined. A push that
 * isn't a release commit gets a run whose every job is skipped: it checked nothing, so it counts as
 * no run and never hides an older one.
 */
export function pickCheckRun(list, sha) {
  return list
    .filter((run) => run.event === "push" && run.headBranch === "main" && run.headSha === sha)
    .filter((run) => run.conclusion !== "skipped")
    .toSorted((a, b) => b.databaseId - a.databaseId)[0];
}

/**
 * What a run (`gh run view --json …`) says about the release check on `sha`:
 * `{ problems, pending, jobs }`. `problems` refuse it outright: not the `event` run of the check
 * workflow on `branch` at `sha` (main's push run unless told otherwise), a job that failed or was cancelled, a required job skipped, a lane or shard
 * missing, or a finished run that didn't conclude success. `pending` names what still runs: the
 * jobs not done, or the run itself. `jobs` are every job with its result, once the run concluded
 * success and nothing refuses it.
 */
export function checkRunState(view, { sha, workflowId, event = "push", branch = "main" }) {
  const problems = [];
  if (view.event !== event) problems.push(`it is a ${view.event} run`);
  if (view.headBranch !== branch) problems.push(`it ran on ${view.headBranch}`);
  if (view.headSha !== sha) problems.push(`it ran at ${view.headSha}`);
  if (view.workflowDatabaseId !== workflowId)
    problems.push(
      `it is workflow ${view.workflowDatabaseId}, not ${CHECK_WORKFLOW} (${workflowId})`,
    );
  const done = view.status === "completed";
  const jobs = view.jobs ?? [];
  const pending = [];
  for (const job of jobs) {
    if (BAD.has(job.conclusion)) problems.push(`its job "${job.name}" ended ${job.conclusion}`);
    else if (job.status !== "completed") pending.push(job.name);
    else if (job.conclusion === "skipped" && SKIPPABLE_JOBS.has(job.name)) continue;
    else if (job.conclusion !== "success")
      problems.push(`its job "${job.name}" is ${job.conclusion || job.status}`);
  }
  if (done && view.conclusion !== "success")
    problems.push(`it ended ${view.conclusion || "without a conclusion"}`);
  if (!done && !pending.length) pending.push("the run");
  for (const lane of CHECK_LANES) {
    const own = jobs.filter((job) => job.name === lane || job.name.startsWith(`${lane} `));
    if (own.length === 0) {
      if (done) problems.push(`it has no "${lane}" job`);
      else if (!pending.includes(lane)) pending.push(lane);
      continue;
    }
    const shards = own.map((job) => /^(\d+)\/(\d+)$/.exec(job.name.slice(lane.length + 1)));
    if (lane === "check static") {
      if (own.length !== 1 || own[0].name !== lane)
        problems.push(`its "${lane}" jobs are named ${own.map((job) => job.name).join(", ")}`);
    } else if (shards.includes(null))
      problems.push(`its "${lane}" jobs are named ${own.map((job) => job.name).join(", ")}`);
    else {
      const total = Number(shards[0][2]);
      const seen = shards.map((m) => Number(m[1])).toSorted((a, b) => a - b);
      if (
        shards.some((m) => Number(m[2]) !== total) ||
        JSON.stringify(seen) !== JSON.stringify(Array.from({ length: total }, (_, i) => i + 1))
      )
        problems.push(`its "${lane}" shards are ${own.map((job) => job.name).join(", ")}`);
    }
  }
  if (problems.length) return { problems, pending: [], jobs: [] };
  if (pending.length) return { problems, pending, jobs: [] };
  return {
    problems,
    pending,
    jobs: jobs.map(({ name, conclusion }) => ({ name, conclusion })),
  };
}

/** How the messages name a run of `event`. */
export const checkRunName = ({ event }) =>
  event === "push" ? "main's check run" : "the manual check run";

const short = (hash) => String(hash).slice(0, 12);

/**
 * Finds the check run that stands for the release commit `sha`, whose git tree is `tree`: main's
 * push run at `sha`, else the newest manual run that succeeded on an equal tree. Returns
 * `{ workflowId, runId, url, event, branch, runCommit, tree }`, or undefined when there is none
 * (yet), after telling `say` why each manual run was refused. Throws CheckRunRefused when main's
 * push run already failed, and a plain Error when GitHub couldn't be asked.
 */
export function findCheckRun({ gh, repo, sha, tree, say = () => {} }) {
  const workflow = json(
    gh(["api", `repos/${repo}/actions/workflows/check.yml`]),
    `reading ${CHECK_WORKFLOW}`,
  );
  if (workflow.path !== CHECK_WORKFLOW) throw new Error(`the workflow is ${workflow.path}`);
  const list = json(
    gh([
      "run",
      "list",
      "--repo",
      repo,
      "--workflow",
      "check.yml",
      "--event",
      "push",
      "--branch",
      "main",
      "--commit",
      sha,
      "--limit",
      "20",
      "--json",
      RUN_FIELDS,
    ]),
    "listing main's check runs",
  );
  const run = pickCheckRun(list, sha);
  if (!run) return findManualRun({ gh, repo, tree, workflowId: workflow.id, say });
  const view = viewRun(gh, repo, run.databaseId);
  const { problems } = checkRunState(view, { sha, workflowId: workflow.id });
  if (problems.length)
    throw new CheckRunRefused(`main's check run ${view.url}: ${problems.join("; ")}`);
  return {
    workflowId: workflow.id,
    runId: run.databaseId,
    url: view.url,
    event: "push",
    branch: "main",
    runCommit: sha,
    tree,
  };
}

/** The newest manual run of the check workflow that succeeded on `tree`, or undefined. */
function findManualRun({ gh, repo, tree, workflowId, say }) {
  if (!/^[0-9a-f]{40,64}$/.test(tree ?? "")) throw new Error(`no release tree to compare: ${tree}`);
  const { workflow_runs: listed } = json(
    gh([
      "api",
      `repos/${repo}/actions/workflows/${workflowId}/runs?event=workflow_dispatch&per_page=100`,
    ]),
    "listing the manual check runs",
  );
  const runs = listed.toSorted((a, b) => b.id - a.id);
  const others = runs.filter((run) => run.head_commit?.tree_id !== tree);
  if (others.length)
    say(
      `  check: refused ${others.length} manual run(s) on another tree than ${short(tree)}, the ` +
        `newest ${others[0].html_url} (tree ${short(others[0].head_commit?.tree_id ?? "unknown")})`,
    );
  for (const run of runs) {
    if (run.head_commit?.tree_id !== tree) continue;
    const refuse = (why) => say(`  check: refused the manual run ${run.html_url}: ${why}`);
    if (run.event !== "workflow_dispatch") {
      refuse(`it is a ${run.event} run`);
      continue;
    }
    const home = [run.repository?.full_name, run.head_repository?.full_name];
    if (home.some((name) => name !== repo)) {
      refuse(`it ran from ${home.find((name) => name !== repo) ?? "an unknown repository"}`);
      continue;
    }
    // The listing's tree is a copy; the commit itself has the last word.
    const commit = json(
      gh(["api", `repos/${repo}/git/commits/${run.head_sha}`]),
      `reading commit ${short(run.head_sha)}`,
    );
    if (commit.sha !== run.head_sha || commit.tree?.sha !== tree) {
      refuse(`its commit ${short(run.head_sha)} has tree ${short(commit.tree?.sha)}`);
      continue;
    }
    const found = {
      workflowId,
      runId: run.id,
      url: run.html_url,
      event: "workflow_dispatch",
      branch: run.head_branch,
      runCommit: run.head_sha,
      tree,
    };
    const { problems, pending } = checkRunState(viewRun(gh, repo, run.id), {
      ...found,
      sha: found.runCommit,
    });
    if (problems.length) refuse(problems.join("; "));
    else if (pending.length) refuse(`it still runs ${pending.join(", ")}`);
    else return found;
  }
  return undefined;
}

/**
 * The check run `release:rc --check <mode>` takes the tests from, or undefined when `auto` runs the
 * whole check here instead. Throws, with what to do, when the release must stop: main's push run
 * failed, `ci` has no accepted run, or `namesThisMac` says the run's branch can't be published.
 */
export function chooseCheckRun(mode, { gh, repo, sha, tree, say, namesThisMac }) {
  let found;
  try {
    found = findCheckRun({ gh, repo, sha, tree, say });
  } catch (error) {
    if (error instanceof CheckRunRefused)
      throw new Error(
        `${error.message}. Fix main, or pass --check local to run the whole check here.`,
        { cause: error },
      );
    if (mode === "ci")
      throw new Error(`${error.message}; pass --check local to run it here.`, { cause: error });
    say(`  check: couldn't read GitHub's check runs (${error.message}); the whole check runs here`);
    return undefined;
  }
  if (!found && mode === "ci")
    throw new Error(
      `GitHub has no accepted check run for ${sha.slice(0, 8)} yet; wait for it, start one on this ` +
        "tree (docs/RELEASING.md), or pass --check local.",
    );
  // BUILD-INFO.json will name the branch; better to stop now than after notarization.
  if (found && namesThisMac(found.branch))
    throw new Error(
      "the manual check run's branch name contains a local path or the account name, which " +
        "BUILD-INFO.json can't carry; pass --check local.",
    );
  say(
    found
      ? `  check: tests from ${checkRunName(found)} ${found.url}`
      : `  check: no accepted check run for ${sha.slice(0, 8)}; the whole check runs here`,
  );
  return found;
}

const viewRun = (gh, repo, runId) =>
  json(
    gh(["run", "view", String(runId), "--repo", repo, "--json", VIEW_FIELDS]),
    "reading the check run",
  );

/**
 * Waits until the run `findCheckRun` found has concluded success with every required job succeeded,
 * and returns the evidence for BUILD-INFO.json: `{ workflow, runId, runAttempt, url, event, branch,
 * runCommit, tree, sourceCommit, conclusion, jobs }`. The run ran at `runCommit`; `sourceCommit` is
 * the release commit `sha`, and `tree` the git tree both have. They are one commit on a push run.
 * Throws as soon as any job fails, or when the run doesn't finish in `finishMs`.
 */
export async function waitForCheckRun(
  found,
  {
    gh,
    repo,
    sha,
    say = () => {},
    sleep = sleepFor,
    now = Date.now,
    finishMs = CI_FINISH_MS,
    pollMs = CI_POLL_MS,
  },
) {
  const { workflowId, runId, event, branch, runCommit, tree } = found;
  const name = checkRunName(found);
  const finishBy = now() + finishMs;
  let said = false;
  for (;;) {
    const view = viewRun(gh, repo, runId);
    const { problems, pending, jobs } = checkRunState(view, {
      sha: runCommit,
      workflowId,
      event,
      branch,
    });
    if (problems.length) throw new CheckRunRefused(`${name} ${view.url}: ${problems.join("; ")}`);
    if (!pending.length)
      return {
        workflow: CHECK_WORKFLOW,
        runId: view.databaseId,
        runAttempt: view.attempt ?? 1,
        url: view.url,
        event: view.event,
        branch: view.headBranch,
        runCommit: view.headSha,
        tree,
        sourceCommit: sha,
        conclusion: view.conclusion,
        jobs,
      };
    if (now() > finishBy) throw new Error(`${name} ${view.url} still runs ${pending.join(", ")}`);
    if (!said) say(`  waiting for ${name}: ${pending.join(", ")}`);
    said = true;
    await sleep(pollMs);
  }
}

/** One line on what the CI evidence covered, for the logs and the draft's build notes. */
export const describeCheckRun = (evidence) => {
  const count = (lane) => evidence.jobs.filter((job) => job.name.startsWith(lane)).length;
  const where =
    evidence.event === "push"
      ? `main CI run ${evidence.runId} (attempt ${evidence.runAttempt}) concluded success at ` +
        short(evidence.sourceCommit)
      : `manual CI run ${evidence.runId} (${evidence.event}, attempt ${evidence.runAttempt}) on ` +
        `\`${evidence.branch}\` concluded success at ${short(evidence.runCommit)}, whose tree ` +
        `${short(evidence.tree)} is release commit ${short(evidence.sourceCommit)}'s`;
  return (
    `${where}: ${evidence.jobs.filter((job) => job.conclusion === "success").length} ` +
    `jobs passed, check static, ${count("check tests")} check tests and ${count("macos tests")} ` +
    "macos tests shards among them"
  );
};
