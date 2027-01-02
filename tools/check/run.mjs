#!/usr/bin/env node
// `bun run check`: the full local gate. Frozen install, scaffold, docs, release metadata, lint,
// format and types, then every Vitest project once, with each stage's wall time at the end.
//
// Locally the tests first take a machine-wide check slot (slots.mjs), so full checks from several
// worktrees take turns rather than starving each other into timeouts, and each uses its share of
// the cores. On CI (one checkout per job) there is no slot and Vitest keeps three workers.
//
// `bun run check:affected` is the development loop: the same static stages (seconds), then only
// the Vitest projects the branch's changes against `origin/main` can affect, by the workspace
// dependency graph (affected.mjs). It takes no slot: the merge gate stays the full check.
//
// Under the solo merge policy Gram runs `check:ci` itself, on the PR's head merged onto its base in a
// worktree of its own, and accepts that pass in place of GitHub CI (packages/server/src/git/
// local-checks.ts). A run here informs; it records nothing the merge gate reads.
//
// `bun run check:cancel` stops this checkout's running check and every stage it started, and
// nothing else: each stage runs in a process group of its own, recorded per checkout.
//
// On CI a shard whose tests fail in a few files runs those files once more, alone, and passes if
// they do, naming each such flaky test as a warning (rerun.mjs). A local check never reruns.
//
// CI splits the check across jobs: `--only static` runs the static stages alone, and
// `--only tests --shard <i>/<n>` one Vitest shard alone, so the jobs together run it all once.
// `--projects <a,b>` keeps a tests job to those Vitest projects. plan.mjs prints the jobs.
//
//   bun run check [--no-slot] [--workers <n>] [--only static|tests] [--shard <i>/<n>]
//                 [--projects <a,b>]
//   bun run check:affected [--base <ref>] [--workers <n>]
//   bun run check:cancel
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { affected, workspaces } from "./affected.mjs";
import { webReferences, focusedFiles, shadowResult } from "./focus.mjs";
import { TOOL_FIXTURES } from "./parts.mjs";
import { failedFiles, flakyReport, shouldRerun } from "./rerun.mjs";
import { slowFiles } from "./timings.mjs";
import { vitestArgs } from "./vitest-args.mjs";
import {
  acquireSlot,
  alive,
  clearRun,
  readRun,
  slotCount,
  workersPerSlot,
  writeRun,
} from "./slots.mjs";
import { setTimeout as sleep } from "node:timers/promises";

const root = fileURLToPath(new URL("../../", import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
// `typecheck` is `bun check --no-script`. A Bun without its type checker runs this script for it
// instead, which would run `typecheck` again without end.
if (flag("--no-script"))
  throw new Error(
    "This Bun has no type checker, so `bun check` ran the check script. Install the Bun that .bun-version names.",
  );
const affectedMode = flag("--affected");
const only = option("--only");
if (only !== undefined && only !== "static" && only !== "tests")
  throw new Error(`--only must be "static" or "tests", not "${only}"`);
const shard = option("--shard");
if (shard !== undefined) {
  const [index, count] = shard.split("/").map(Number);
  if (!/^\d+\/\d+$/.test(shard) || index < 1 || index > count)
    throw new Error(`--shard must be <index>/<count> with 1 <= index <= count, not "${shard}"`);
  if (only !== "tests") throw new Error("--shard needs --only tests: each shard runs once");
}
const named = option("--projects")?.split(",");
if (named !== undefined) {
  const known = [...workspaces(root).map((ws) => ws.project), "tools"];
  const unknown = named.filter((project) => !known.includes(project));
  if (unknown.length > 0) throw new Error(`--projects names no Vitest project "${unknown[0]}"`);
  if (only !== "tests" || affectedMode) throw new Error("--projects needs --only tests");
}
const omitted = TOOL_FIXTURES.get(args.find((arg) => TOOL_FIXTURES.has(arg))) ?? [];
if (omitted.length && (!named || !shard || flag("--shadow") || flag("--focus")))
  throw new Error("Tool fixture selection needs a project shard");
const ci = Boolean(process.env["CI"]);

const noop = () => {};
const seconds = (ms) => (ms / 1000).toFixed(1);
const say = (text) => process.stdout.write(`${text}\n`);
/** Signals each recorded process group of `run`, ignoring ones already gone. */
const signalGroups = (groups, signal) => {
  for (const pid of groups) {
    try {
      process.kill(-pid, signal);
    } catch {
      // Already exited.
    }
  }
};

if (flag("--cancel")) {
  const running = readRun(root);
  if (running === undefined || !alive(running.pid)) {
    say(`No check is running in ${root}.`);
    process.exit(0);
  }
  say(`Stopping the check in ${root} (pid ${running.pid}, since ${running.since}).`);
  process.kill(running.pid, "SIGTERM");
  for (let i = 0; i < 100 && alive(running.pid); i++) await sleep(100);
  // It didn't stop its stages in time: they are this checkout's own groups, so end them.
  const left = (readRun(root) ?? running).groups ?? [];
  signalGroups(left, "SIGKILL");
  if (alive(running.pid)) process.kill(running.pid, "SIGKILL");
  say("Stopped.");
  process.exit(0);
}

/** Process groups of the stages running now; each stage leads its own. */
const groups = new Set();
const record = (since) =>
  writeRun(root, {
    pid: process.pid,
    since,
    mode: affectedMode ? "affected" : "full",
    groups: [...groups],
  });

/** Runs one command, buffering its output unless `stream`; a failed stage prints its output. */
function run(name, cmd, cmdArgs, { stream = false, env } = {}) {
  const begin = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, {
      cwd: root,
      env,
      detached: true,
      stdio: stream ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
    });
    if (child.pid !== undefined) {
      groups.add(child.pid);
      record(startedAt.toISOString());
    }
    let output = "";
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.stderr?.on("data", (chunk) => (output += chunk));
    child.once("error", (error) => {
      output += String(error);
      resolve({ name, ok: false, ms: Date.now() - begin, output });
    });
    child.once("exit", (code) => {
      groups.delete(child.pid);
      record(startedAt.toISOString());
      resolve({ name, ok: code === 0, ms: Date.now() - begin, output });
    });
  });
}

const report = (result) => {
  say(`  ${result.ok ? "ok    " : "FAILED"} ${result.name} (${seconds(result.ms)}s)`);
  if (!result.ok && result.output) process.stdout.write(result.output.replace(/^/gm, "    "));
};

const git = (gitArgs) =>
  execFileSync("git", gitArgs, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });

/** Paths the branch changes against `base`'s merge base, uncommitted and untracked ones too. */
function changedPaths(base) {
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  const lines = [
    ...git(["diff", "--name-only", "--relative", "--no-renames", mergeBase]).split("\n"),
    ...git(["ls-files", "--others", "--exclude-standard"]).split("\n"),
  ];
  return { mergeBase, paths: [...new Set(lines.filter((line) => line !== ""))] };
}

const shadow = flag("--shadow");
let selection;
if (flag("--focus") || shadow) {
  if (only !== "tests" || affectedMode || (flag("--focus") && (shard || named || shadow)))
    throw new Error("Invalid focused or shadow test arguments");
  const paths = (options) => git(options).split("\0").filter(Boolean);
  selection = focusedFiles(
    paths(["diff", "--name-only", "--relative", "--no-renames", "-z", "HEAD^1", "HEAD", "--"]),
    paths(["ls-files", "-z"]),
    (names) => webReferences(root, names),
  );
  if (!selection) throw new Error("The focused PR selection no longer matches the plan");
  say(`▸ ${shadow ? "Shadow" : "Focused"} PR check: ${selection.length} files`);
}
const focus = shadow ? undefined : selection;

const startedAt = new Date();
const results = [];
let free = noop;

// Stopped (Ctrl-C, or check:cancel): end every stage's group, give the slot back, and say so.
const stop = (signal) => {
  signalGroups(groups, "SIGTERM");
  free();
  clearRun(root);
  say(`\nCheck stopped (${signal}).`);
  process.exit(signal === "SIGINT" ? 130 : 143);
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
process.once("exit", () => clearRun(root));
record(startedAt.toISOString());

let projects = named;
if (affectedMode) {
  const base = option("--base") ?? "origin/main";
  const { mergeBase, paths } = changedPaths(base);
  const scope = affected(paths, workspaces(root));
  projects = scope.projects;
  say(
    `▸ Affected by ${paths.length} changed ${paths.length === 1 ? "path" : "paths"} since ` +
      `${base} (${mergeBase.slice(0, 12)}): ` +
      (scope.all
        ? `everything (${scope.reason})`
        : projects.length === 0
          ? "no Vitest project"
          : projects.join(", ")),
  );
}

// Quick, independent stages run side by side; together they take seconds next to the tests.
if (only !== "tests") say("▸ Static");
if (!affectedMode && only !== "tests") {
  const install = await run("install", "bun", ["install", "--frozen-lockfile"]);
  report(install);
  results.push(install);
}
if (results.every((result) => result.ok) && only !== "tests") {
  const quick = await Promise.all([
    run("scaffold", "node", ["tools/check-public-scaffold.mjs"]),
    run("docs", "node", ["tools/check-docs.mjs"]),
    run("release-metadata", "node", ["tools/check-release-please.mjs"]),
    run("lint", "bun", ["run", "lint"]),
    run("format", "bun", ["run", "fmt:check"]),
    run("types", "bun", ["run", "typecheck"]),
    run("kit budget", "bun", ["run", "--filter", "@gram/web", "check:kit-lite"]),
  ]);
  for (const result of quick) report(result);
  results.push(...quick);
}

if (
  results.every((result) => result.ok) &&
  only !== "static" &&
  (projects === undefined || projects.length > 0)
) {
  const slots = slotCount();
  const workers = Number(
    option("--workers") ?? process.env["GRAM_CHECK_WORKERS"] ?? (ci ? 3 : workersPerSlot(slots)),
  );
  if (!Number.isInteger(workers) || workers < 1) throw new Error(`invalid workers "${workers}"`);
  if (!affectedMode && !ci && !flag("--no-slot") && process.env["GRAM_CHECK_SLOT"] !== "0") {
    const waited = Date.now();
    free = await acquireSlot({
      slots,
      label: root,
      onWait: (holders) =>
        say(
          `▸ Waiting for one of ${slots} check slots on this machine, held by:\n` +
            holders.map((h) => `    ${h.cwd} (pid ${h.pid}, since ${h.since})`).join("\n"),
        ),
    });
    const ms = Date.now() - waited;
    if (ms >= 1000) results.push({ name: "slot wait", ok: true, ms });
  }
  const reportDir = mkdtempSync(join(tmpdir(), "gram-check-"));
  const reportFile = join(reportDir, "vitest.json");
  // Node can reuse compiled dependencies across otherwise isolated workers.
  // The bytecode and the closed, migrated SQLite fixture are private to this
  // check. Discard both with the reports. A new command always starts cold.
  const testOptions = {
    stream: true,
    env: ci
      ? {
          ...process.env,
          NODE_COMPILE_CACHE: join(reportDir, "bytecode"),
          GRAM_CHECK_SEEDS: reportDir,
        }
      : undefined,
  };
  say(
    `▸ Tests (${shard === undefined ? "" : `shard ${shard}, `}${workers} workers, ` +
      `${availableParallelism()} cores)`,
  );
  const tests = await run(
    "tests",
    "node",
    [
      "node_modules/vitest/vitest.mjs",
      ...vitestArgs({ workers, projects, shard, reportFile }),
      ...omitted.flatMap((file) => ["--exclude", file]),
      ...(focus ?? []),
    ],
    testOptions,
  );
  free();
  free = noop;
  results.push(tests);
  let failed = [];
  let comparison;
  try {
    const json = JSON.parse(readFileSync(reportFile, "utf8"));
    tests.summary =
      `${json.numPassedTests} passed, ${json.numFailedTests} failed, ` +
      `${json.numPendingTests + json.numTodoTests} skipped, ${json.testResults.length} files`;
    say("\n▸ Slowest test files (including hooks)");
    for (const { file, ms } of slowFiles(json, root)) {
      say(`  ${seconds(ms).padStart(6)}s  ${file}`);
    }
    if (focus) {
      const reported = new Set(json.testResults.map((file) => file.name));
      const missing = focus.filter((path) => !reported.has(join(root, path)));
      if (missing.length) throw new Error(`Missing test files: ${missing.join(", ")}`);
    }
    if (!tests.ok) failed = failedFiles(json, root);
    if (shadow)
      comparison = shadowResult(
        selection,
        json.testResults.map((file) => relative(root, file.name).split("\\").join("/")),
        failed.map(({ file }) => file),
      );
  } catch (error) {
    tests.ok = false;
    tests.summary = `Incomplete Vitest report: ${error.message}`;
  }
  report(tests);
  // On CI, a few failed files run once more, alone: a flake then costs this, not a rerun of the
  // whole job, and is named so it gets fixed (rerun.mjs). A local check never reruns.
  if (ci && !tests.ok && shouldRerun(failed) && process.env["GRAM_CHECK_RERUN"] !== "0") {
    const again = join(reportDir, "rerun.json");
    say(`\n▸ Rerunning ${failed.length} failed ${failed.length === 1 ? "file" : "files"} alone`);
    const rerun = await run(
      "tests rerun",
      "node",
      [
        "node_modules/vitest/vitest.mjs",
        ...vitestArgs({ workers: Math.min(workers, failed.length), reportFile: again }),
        ...failed.map(({ path }) => path),
      ],
      testOptions,
    );
    results.push(rerun);
    if (rerun.ok) {
      const { lines, summary } = flakyReport(failed);
      for (const line of lines) say(line);
      if (process.env["GITHUB_STEP_SUMMARY"])
        appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `${summary}\n`);
      tests.ok = true;
      tests.summary += `; ${failed.length} flaky ${failed.length === 1 ? "file" : "files"} passed alone`;
    }
    report(rerun);
  }
  if (comparison) {
    const missed = comparison.missed.length;
    const summary = `Gram focus shadow at ${process.env["GITHUB_SHA"] ?? "local"} selected ${comparison.matched} files in this shard and omitted ${missed} first-run failing files.`;
    say(summary);
    if (process.env["GITHUB_STEP_SUMMARY"])
      appendFileSync(process.env["GITHUB_STEP_SUMMARY"], summary + "\n");
    if (!tests.ok && missed) {
      say(
        `::warning title=Gram focus missed failure::${missed} failing files outside proposed PR selection. Keep affected checks enabled.`,
      );
      say(JSON.stringify(comparison.missed));
    }
  }
  rmSync(reportDir, { recursive: true, force: true });
}

const ok = results.every((result) => result.ok);
say("\n▸ Stages");
for (const result of results) {
  say(
    `  ${result.name.padEnd(17)} ${seconds(result.ms).padStart(6)}s${result.ok ? "" : "  FAILED"}` +
      `${result.summary ? `  ${result.summary}` : ""}`,
  );
}
say(`  ${"total".padEnd(17)} ${seconds(Date.now() - startedAt.getTime()).padStart(6)}s`);
if (affectedMode && ok)
  say("\nAffected checks passed. The merge gate is still the full `bun run check`.");
process.exit(ok ? 0 : 1);
