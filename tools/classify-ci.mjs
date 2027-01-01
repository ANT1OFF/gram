// No install or new dependency is needed for classification on pinned Node 26.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { prProjects, workspaces } from "./check/affected.mjs";
import { checkPrInputs } from "./check/pr-inputs.mjs";
import {
  CI_LANES,
  ciDiffArgs,
  ciPlan,
  focusedBrowser,
  DOCUMENTATION_POLICY,
} from "../packages/git/src/ci-policy.ts";

// Main pushes, manual runs and anything this can't classify run every lane.
let selected = new Set(CI_LANES);
let kind = "code";
let focused = false;
let projects;
let specs;
const { CI_EVENT, CI_BASE, CI_HEAD, CI_MERGE, CI_HEAD_REF, CI_DRAFT, GITHUB_OUTPUT } = process.env;
const git = (args) =>
  execFileSync("git", ["--no-replace-objects", ...args], { encoding: "utf8" }).trim();
if (
  CI_EVENT === "pull_request" &&
  [CI_BASE, CI_HEAD, CI_MERGE].every((sha) => /^[a-f0-9]{40}$/.test(sha ?? ""))
) {
  try {
    // Classify from the event's merge of exactly base and head, as the workflow's jobs run: a
    // checkout of the branch alone would run its own classifier against another workflow.
    if (
      git(["rev-parse", "HEAD"]) !== CI_MERGE ||
      git(["show", "-s", "--format=%P", "HEAD"]) !== `${CI_BASE} ${CI_HEAD}`
    )
      throw new Error("Classification checkout isn't the event's merge of base and head");
    const policy = JSON.parse(
      execFileSync("git", ["--no-replace-objects", "show", `${CI_BASE}:.gram/merge-ci.json`], {
        encoding: "utf8",
      }),
    );
    if (policy.documentationPolicy === DOCUMENTATION_POLICY) {
      const diff = (ref) =>
        execFileSync("git", ciDiffArgs(CI_BASE, ref), {
          encoding: "utf8",
          maxBuffer: 2 * 1024 * 1024,
        });
      const original = diff(CI_HEAD);
      const ordinary = CI_HEAD_REF && !CI_HEAD_REF.startsWith("release-please--");
      const merged = ordinary ? diff(CI_MERGE) : undefined;
      // A stale branch can differ from the actual merge. Only narrow additional
      // lanes when the two plans cover exactly the same blobs and paths.
      const plan = ciPlan(
        original,
        policy.targetedHeavy === true && process.env.GRAM_PR_HEAVY !== "off" && merged === original,
      );
      if (plan.lanes === "docs") {
        kind = "docs";
        selected = new Set();
      } else {
        selected = new Set(plan.lanes);
        focused =
          plan.focused &&
          policy.workflows?.some((workflow) => focusedBrowser(CI_HEAD_REF, workflow)) === true;
        // Compare the tree actually tested with its first parent. The head
        // can lack unrelated commits that have landed on the base since.
        if (focused) specs = plan.specs;
        if (merged && selected.has("tests")) {
          try {
            projects = prProjects(merged, workspaces(process.cwd()), specs !== undefined);
          } catch {
            console.warn("Workspace graph unavailable. Running every Vitest project.");
          }
        }
      }
    }
  } catch {
    // Missing objects/policy, command errors and output limits never authorize skipping tests.
    kind = "code";
    focused = false;
    projects = undefined;
    specs = undefined;
    selected = new Set(CI_LANES);
  }
}
// A proven input error must fail classification outside the diff fallback.
checkPrInputs(CI_EVENT, kind, CI_HEAD_REF);
if (
  kind === "code" &&
  CI_EVENT === "pull_request" &&
  CI_DRAFT === "true" &&
  (CI_HEAD_REF ?? "").startsWith("release-please--")
)
  selected = new Set([...selected].filter((lane) => lane === "static" || lane === "tests"));
const lanes = CI_LANES.filter((lane) => selected.has(lane));
console.log(`CI qualification: ${kind}${kind === "docs" ? "" : ` (${lanes.join(", ")})`}`);
if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `kind=${kind}\nlanes=${JSON.stringify(lanes)}\n`);
if (focused && GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, "browser=focused\n");
if (projects && GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `projects=${projects}\n`);
if (specs && GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `specs=${specs.join("|")}\n`);
