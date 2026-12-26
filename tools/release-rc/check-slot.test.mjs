import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, it } from "vitest";

import { acquireSlot, holders, slotDir } from "../check/slots.mjs";
import { withReleaseCheckSlot } from "./check-slot.mjs";

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const print = (text) => `printf '%s\\n' '${text.replaceAll("'", "'\\''")}'`;
const json = (value) => print(JSON.stringify(value));

/**
 * A source checkout and stub `git`, `gh`, `bun`, `security` and `xcrun` for running rc.mjs up to
 * its first check: the repository `gh repo view` describes, its latest release, its releases and
 * its tags, and with `ci` (its jobs) main's check run at the commit, or with `manual` too, a manual
 * run of those jobs on that branch, at another commit with the same tree. `start(args)` runs rc.mjs
 * with `args` and returns the child and its output.
 */
function releaseFixture({
  repo = { nameWithOwner: "ANT1OFF/gram", isPrivate: true, defaultBranchRef: { name: "main" } },
  latest = "v0.3.0",
  releases = ["v0.3.0"],
  tags = ["v0.3.0"],
  ci,
  manual,
} = {}) {
  const root = realpathSync(mkdtempSync("/tmp/grs-"));
  dirs.push(root);
  const env = {
    XDG_CACHE_HOME: join(root, "cache"),
    GRAM_CHECK_SLOTS: "1",
    CI: "1",
    PATH: `${root}/bin:/usr/bin:/bin`,
    HOME: join(root, "home"),
  };
  const dir = slotDir(env);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const source = join(root, "source");
  mkdirSync(join(source, "packages/git/src"), { recursive: true });
  mkdirSync(join(source, "apps/desktop"), { recursive: true });
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({
      version: "0.4.0",
      packageManager: "bun@1.4.3",
      workspaces: { catalog: {} },
    }),
  );
  writeFileSync(join(source, ".bun-version"), "1.4.3");
  writeFileSync(join(source, ".node-version"), process.versions.node);
  writeFileSync(join(source, ".release-please-manifest.json"), '{".":"0.4.0"}');
  writeFileSync(join(source, "apps/desktop/package.json"), '{"version":"0.4.0"}');
  writeFileSync(
    join(source, "bun.lock"),
    '"apps/desktop": {"name": "@gram/desktop", "version": "0.4.0"}',
  );
  writeFileSync(
    join(source, "packages/git/src/mac-signature.ts"),
    'export const GRAM_MAC_TEAM_ID="FAKETEAM01", SIGNED_MAC_BUILD_SCHEMA=1, SIGNED_MAC_BUNDLE_ID="fake", macRequirementSha256=()=>"", verifyMacCodeSignature=()=>{};',
  );
  // rc.mjs runs in Node. Its CLI doubles only match arguments and print fixture data.
  const executable = (name, body) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const tree = "a".repeat(40);
  const at = "b".repeat(40);
  executable(
    "git",
    `case "$*" in
  'rev-parse --show-toplevel') ${print(source)} ;;
  'rev-parse '*) ${print(tree)} ;;
  'remote get-url origin') echo https://github.com/ANT1OFF/gram.git ;;
  'tag --list v*') ${print(tags.join("\n"))} ;;
  'status --porcelain --untracked-files=normal'|'fetch --quiet --tags origin main'|'ls-remote --tags --refs origin v*') ;;
  *) exit 99 ;;
esac`,
  );
  const push = { databaseId: 501, event: "push", headBranch: "main", headSha: tree };
  const dispatch = { databaseId: 601, event: "workflow_dispatch", headBranch: manual, headSha: at };
  const view = (run, status, conclusion) =>
    json({
      ...run,
      workflowDatabaseId: 3,
      status,
      conclusion,
      attempt: 1,
      url: `https://github.com/ANT1OFF/gram/actions/runs/${run.databaseId}`,
      jobs: ci,
    });
  const here = { full_name: "ANT1OFF/gram" };
  const manualRun = {
    id: dispatch.databaseId,
    html_url: "https://github.com/ANT1OFF/gram/actions/runs/601",
    event: dispatch.event,
    head_branch: manual,
    head_sha: at,
    head_commit: { tree_id: tree },
    repository: here,
    head_repository: here,
  };
  const checks = ci
    ? `'api repos/ANT1OFF/gram/actions/workflows/check.yml') ${json({ id: 3, path: ".github/workflows/check.yml" })} ;;
  'run list --repo ANT1OFF/gram --workflow check.yml '*' --commit ${tree} '*) ${json(manual ? [] : [push])} ;;
  'run view 501 '*) ${view(push, "in_progress", "")} ;;
  'api repos/ANT1OFF/gram/actions/workflows/3/runs?event=workflow_dispatch'*) ${json({ workflow_runs: manual ? [manualRun] : [] })} ;;`
    : "";
  const dispatched = manual
    ? `'api repos/ANT1OFF/gram/git/commits/${at}') ${json({ sha: at, tree: { sha: tree } })} ;;
  'run view 601 '*) ${view(dispatch, "completed", "success")} ;;`
    : "";
  executable(
    "gh",
    `printf '%s\\n' "$*" >> "${root}/gh.log"
case "$*" in
  'repo view '*) ${json(repo)} ;;
  ${checks}
  ${dispatched}
  *releases/latest*) ${latest ? print(latest) : "echo 'HTTP 404' >&2; exit 1"} ;;
  *'releases?'*) ${print(releases.join("\n"))} ;;
  'workflow run release-linux.yml '*) printf '%s\\n' "$*" >> "${root}/dispatched.log" ;;
  'auth status --hostname github.com') ;;
  *) exit 99 ;;
esac`,
  );
  const marker = join(root, "entered.json");
  executable(
    "bun",
    `case "$*" in
  --version) echo 1.4.3 ;;
  'pm cache') ${print(join(root, "bun-cache"))} ;;
  'install --frozen-lockfile') cp "${join(dir, "slot-0/owner.json")}" "${marker}" || exit 99; exit 42 ;;
  *) exit 99 ;;
esac`,
  );
  executable(
    "security",
    print(`  1) ${"A".repeat(40)} "Developer ID Application: Example (FAKETEAM01)"`),
  );
  executable("xcrun", print("{}"));
  // Intercept only the two absolute macOS commands, before rc.mjs imports their ESM bindings.
  // Even on macOS this fixture cannot touch the actual keychain or xcrun.
  const bootstrap = join(root, "bootstrap.mjs");
  writeFileSync(
    bootstrap,
    `import cp from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
const original=cp.spawnSync;
cp.spawnSync=(cmd,args,opts)=>original(cmd==="/usr/bin/security" ? ${JSON.stringify(join(bin, "security"))} : cmd==="/usr/bin/xcrun" ? ${JSON.stringify(join(bin, "xcrun"))} : cmd,args,opts);
syncBuiltinESMExports();
Object.defineProperty(process,"platform",{value:"darwin"});
Object.defineProperty(process,"arch",{value:"arm64"});
await import(${JSON.stringify(new URL("./rc.mjs", import.meta.url).href)});`,
  );
  const start = (args) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        bootstrap,
        fileURLToPath(new URL("./rc.mjs", import.meta.url)),
        ...args,
        "--no-publish",
        "--source",
        source,
        "--work",
        join(root, "work"),
        "--bun",
        join(bin, "bun"),
      ],
      { env },
    );
    const result = { child, output: "" };
    child.stdout.on("data", (s) => (result.output += s));
    child.stderr.on("data", (s) => (result.output += s));
    result.exited = new Promise((resolve) => child.once("exit", resolve));
    return result;
  };
  return { root, env, dir, source, marker, start };
}

/** rc.mjs run to its exit: its code and everything it printed. */
const runRelease = async (fixture, args) => {
  const run = fixture.start(args);
  return { code: await run.exited, output: run.output };
};

it.each([false, true])(
  "release entrypoint (stable=%s) waits despite isolated CI stores, then frees on failure",
  async (stable) => {
    const fixture = releaseFixture();
    const { dir, source, marker } = fixture;
    const free = await acquireSlot({ dir, slots: 1, label: "other-worktree" });
    // Both paths stop at our invented install failure.
    const run = fixture.start(stable ? ["--stable", "0.4.0"] : ["0.4.1-rc.1", "--unsigned"]);
    let waited;
    const waiting = new Promise((resolve, reject) => {
      waited = resolve;
      run.child.once("error", reject);
      run.child.once("exit", () =>
        reject(new Error(`release exited before waiting:\n${run.output}`)),
      );
    });
    run.child.stdout.on("data", () => {
      if (run.output.includes("held by:")) waited();
    });
    try {
      await waiting;
      expect(run.output).toContain("other-worktree");
      expect(existsSync(marker)).toBe(false);
    } finally {
      free();
    }
    expect(await run.exited).toBe(1);
    expect(run.output).toContain("install failed");
    expect(JSON.parse(readFileSync(marker, "utf8")).cwd).toBe(source);
    expect(holders(dir)).toEqual([]);
    // A stable run dispatches the Linux build for the same commit, here a dry run (--no-publish);
    // an RC never does.
    const dispatched = join(fixture.root, "dispatched.log");
    if (!stable) expect(existsSync(dispatched)).toBe(false);
    else
      expect(readFileSync(dispatched, "utf8")).toMatch(
        new RegExp(
          `^workflow run release-linux\\.yml --repo ANT1OFF/gram --ref main -f version=0\\.4\\.0 -f source_sha=${"a".repeat(40)} -f nonce=[0-9a-f]{16} -f dry_run=true\n$`,
        ),
      );
  },
  10_000,
);

const PUBLIC = {
  nameWithOwner: "ANT1OFF/gram",
  isPrivate: false,
  defaultBranchRef: { name: "main" },
};

it("cuts a private RC only from a private repository", async () => {
  const { code, output } = await runRelease(releaseFixture({ repo: PUBLIC }), [
    "0.4.1-rc.1",
    "--unsigned",
  ]);
  expect(code).toBe(1);
  expect(output).toMatch(/ANT1OFF\/gram is not private; this script only cuts private RCs/);
}, 10_000);

it("refuses a repository that answers under another name", async () => {
  const fixture = releaseFixture({ repo: { ...PUBLIC, nameWithOwner: "ANT1OFF/gram-dev" } });
  const { code, output } = await runRelease(fixture, ["--stable", "0.4.0"]);
  expect(code).toBe(1);
  expect(output).toMatch(/ANT1OFF\/gram answers as ANT1OFF\/gram-dev/);
}, 10_000);

it("takes a first release only into a repository with no release or tag", async () => {
  const empty = { repo: PUBLIC, latest: "", releases: [], tags: [] };
  // Without the flag, an empty repository says how to cut its first release.
  let run = await runRelease(releaseFixture(empty), ["--stable", "0.4.0"]);
  expect(run.code).toBe(1);
  expect(run.output).toMatch(/first release takes --first-release/);
  // With it, the run gets past the repository checks to the install.
  run = await runRelease(releaseFixture(empty), ["--stable", "0.4.0", "--first-release"]);
  expect(run.output).toContain("install failed");
  // Any release or tag already there refuses it.
  for (const held of [{ releases: ["v0.3.0"] }, { tags: ["v0.3.0"] }]) {
    run = await runRelease(releaseFixture({ ...empty, ...held }), [
      "--stable",
      "0.4.0",
      "--first-release",
    ]);
    expect(run.code).toBe(1);
    expect(run.output).toMatch(/--first-release is for a repository with no releases or tags/);
  }
}, 20_000);

const lanes = (conclusion = "success") =>
  [
    "check static",
    "check tests 1/2",
    "check tests 2/2",
    "macos tests 1/3",
    "macos tests 2/3",
    "macos tests 3/3",
  ].map((name) => ({ name, status: "completed", conclusion }));

it("takes the tests from main's check run on the exact commit, and holds no check slot", async () => {
  const fixture = releaseFixture({ ci: lanes() });
  // Another checkout holds the only slot: the static stages don't wait for it.
  const free = await acquireSlot({ dir: fixture.dir, slots: 1, label: "other-worktree" });
  try {
    const run = await runRelease(fixture, ["--stable", "0.4.0"]);
    expect(run.code).toBe(1);
    expect(run.output).toContain(
      "check: tests from main's check run https://github.com/ANT1OFF/gram/actions/runs/501",
    );
    expect(run.output).not.toContain("held by:");
    expect(run.output).toContain("install failed");
    // The install ran while the other checkout still held the slot.
    expect(JSON.parse(readFileSync(fixture.marker, "utf8")).cwd).toBe("other-worktree");
  } finally {
    free();
  }
}, 10_000);

it("takes the tests from a manual run on the same tree, by itself and with --check ci", async () => {
  for (const args of [[], ["--check", "ci"]]) {
    const fixture = releaseFixture({ ci: lanes(), manual: "perf/x" });
    const free = await acquireSlot({ dir: fixture.dir, slots: 1, label: "other-worktree" });
    try {
      const run = await runRelease(fixture, ["--stable", "0.4.0", ...args]);
      expect(run.output).toContain(
        "check: tests from the manual check run https://github.com/ANT1OFF/gram/actions/runs/601",
      );
      expect(run.output).not.toContain("held by:");
      expect(run.output).toContain("install failed");
    } finally {
      free();
    }
  }
  // A red one is refused, saying why: --check ci stops there.
  const red = releaseFixture({ ci: lanes("failure"), manual: "perf/x" });
  const refused = await runRelease(red, ["--stable", "0.4.0", "--check", "ci"]);
  expect(refused.code).toBe(1);
  expect(refused.output).toMatch(/refused the manual run .*runs\/601: its job .* ended failure/);
  expect(refused.output).toMatch(/no accepted check run/);
  // BUILD-INFO.json couldn't carry a local path in the branch name: it stops before the build.
  const local = releaseFixture({ ci: lanes(), manual: "x/Users/y" });
  const named = await runRelease(local, ["--stable", "0.4.0"]);
  expect(named.code).toBe(1);
  expect(named.output).toMatch(/branch name contains a local path/);
  expect(named.output).not.toContain("▸ Check");
}, 20_000);

it("stops before building on a red check run, and asks nothing with --check local", async () => {
  const red = releaseFixture({
    ci: [...lanes(), { name: "e2e 3/8", status: "completed", conclusion: "failure" }],
  });
  let run = await runRelease(red, ["--stable", "0.4.0"]);
  expect(run.code).toBe(1);
  expect(run.output).toMatch(/main's check run .*runs\/501: its job "e2e 3\/8" ended failure/);
  expect(run.output).not.toContain("install");
  // --check ci refuses a commit main hasn't checked; --check local runs the whole check here.
  run = await runRelease(releaseFixture(), ["--stable", "0.4.0", "--check", "ci"]);
  expect(run.code).toBe(1);
  expect(run.output).toMatch(/pass --check local/);
  const local = releaseFixture({ ci: lanes() });
  const free = await acquireSlot({ dir: local.dir, slots: 1, label: "other-worktree" });
  const waiting = local.start(["--stable", "0.4.0", "--check", "local"]);
  await new Promise((resolve) =>
    waiting.child.stdout.on("data", () => waiting.output.includes("held by:") && resolve()),
  );
  free();
  await waiting.exited;
  expect(readFileSync(join(local.root, "gh.log"), "utf8")).not.toContain("check.yml");
}, 20_000);

it("returns the slot on a failed release check", async () => {
  const root = mkdtempSync(join(tmpdir(), "gram-release-slot-"));
  dirs.push(root);
  const env = { GRAM_CHECK_SLOT_DIR: root, GRAM_CHECK_SLOTS: "1" };
  await expect(
    withReleaseCheckSlot(
      () => {
        throw new Error("check failed");
      },
      { source: "release", env, say: () => {} },
    ),
  ).rejects.toThrow("check failed");
  expect(holders(root)).toEqual([]);
});
