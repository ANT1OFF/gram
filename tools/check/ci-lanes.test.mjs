// The CI lane table in packages/git/src/ci-policy.ts names paths by hand; these keep it true to the
// workspace graph and to what the e2e suite, the bundles and the Vitest suite actually read.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { workspaces } from "./affected.mjs";
import { checkPrInputs } from "./pr-inputs.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const graph = workspaces(root);
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((path) => path !== "");
const sources = tracked.filter((path) => /\.(ts|tsx|mts|mjs|cjs|js)$/.test(path));
const isTest = (path) => /\.test\.(ts|tsx|mjs)$/.test(path);
/** Every module specifier a file names: static and dynamic imports, re-exports, `new URL(…)`. */
const specifiers = (path) =>
  [
    ...readFileSync(join(root, path), "utf8").matchAll(
      /(?:from\s+|import\s*\(\s*|require\s*\(\s*|new URL\(\s*|import\s+)["'`]([^"'`]+)["'`]/g,
    ),
  ].map((match) => match[1]);

const KINDS = ["*.ts", "*.tsx", "*.mts", "*.mjs", "*.cjs", "*.js"];

/**
 * The sources that hold text matching `pattern`. Git reads them side by side, where opening every
 * source from here one at a time outlasts a test's time limit on a busy CI machine.
 */
const sourcesWith = (pattern) => {
  const { status, stdout, stderr } = spawnSync("git", ["grep", "-lzE", pattern, "--", ...KINDS], {
    cwd: root,
    encoding: "utf8",
  });
  if (status !== 0 && status !== 1) throw new Error(`git grep failed: ${stderr}`);
  const found = new Set(stdout.split("\0"));
  return sources.filter((path) => found.has(path));
};

const closure = (start) => {
  const reached = new Set(start);
  for (let grew = true; grew;) {
    grew = false;
    for (const ws of graph)
      if (reached.has(ws.dir))
        for (const dir of ws.uses)
          if (!reached.has(dir)) {
            reached.add(dir);
            grew = true;
          }
  }
  return reached;
};

describe("CI lanes", () => {
  it("lets only apps/desktop skip the e2e suite", () => {
    // The specs reach workspaces through apps/web's graph and by relative source imports.
    const specs = sources.filter((path) => path.startsWith("apps/web/e2e/"));
    const imported = specs.flatMap((path) =>
      specifiers(path).flatMap((spec) => {
        const match = /^(?:\.\.\/)+((?:apps|packages)\/[\w-]+)\//.exec(spec);
        return match === null ? [] : [match[1]];
      }),
    );
    const reached = closure(["apps/web", ...imported]);
    expect(graph.map((ws) => ws.dir).filter((dir) => !reached.has(dir))).toEqual(["apps/desktop"]);
    expect(graph.filter((ws) => ws.uses.includes("apps/desktop"))).toEqual([]);
  });

  it("keeps platform inputs out of server modules exempted from the macOS duplicate", () => {
    const portable = sources.filter((path) =>
      /^packages\/server\/src\/(?:github\/budget|helper\/(?:catch-up|feature-summary|material|stuck))(?:\.test)?\.ts$/.test(
        path,
      ),
    );
    expect(portable).toContain("packages/server/src/github/budget.ts");
    for (const path of portable)
      expect(readFileSync(join(root, path), "utf8"), path).not.toMatch(
        /\b(?:node:|process\.|Deno\.|Bun\.|darwin|win32|require\(|import\()/,
      );
  });

  it("keeps walkthroughs standalone so an edited spec cannot silently change another", () => {
    const imports = sources
      .filter((path) => path.startsWith("apps/web/e2e/"))
      .filter((path) => specifiers(path).some((spec) => /\.spec(\.[cm]?[jt]sx?)?$/.test(spec)));
    expect(imports).toEqual([]);
  });

  it("keeps test files out of every source that isn't a test", () => {
    const named = sourcesWith("\\.test(\\.[a-z]+)?[\"'`]");
    expect(named).toContain("tools/check/ci-lanes.test.mjs");
    const offenders = named
      .filter((path) => !isTest(path))
      .filter((path) => specifiers(path).some((spec) => /\.test(\.[a-z]+)?$/.test(spec)));
    expect(offenders).toEqual([]);
  });

  it("keeps the tests-only tools out of the workspaces and their builds", () => {
    const testsOnly =
      /tools\/(release-rc|release-stable|mock-kit|dead-code|public-text)\/|tools\/(check-docs|check-public-scaffold|scaffold-boundaries|check-release-please|test-release-please|check-dependency-pins)\.mjs/;
    const offenders = sourcesWith(
      "tools/(release|mock-kit|dead-code|public-text|check-|scaffold-|test-)",
    )
      .filter((path) => /^(apps|packages)\//.test(path) && !isTest(path))
      .filter((path) => specifiers(path).some((spec) => testsOnly.test(spec)));
    expect(offenders).toEqual([]);
  });
});

describe("known failures before expensive jobs", () => {
  it("fails invalid release inputs before a draft or ready PR fans out", () => {
    const cwd = mkdtempSync(join(tmpdir(), "gram-preflight-"));
    const workspace = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const release = "release-please--branches--main";
    const check = (branch) => checkPrInputs("pull_request", "code", branch, cwd);
    try {
      for (const path of [
        "packages/agents/package.json",
        "package.json",
        "release-please-config.json",
        ".release-please-manifest.json",
        "bun.lock",
        "apps/desktop/package.json",
      ]) {
        mkdirSync(dirname(join(cwd, path)), { recursive: true });
        copyFileSync(join(root, path), join(cwd, path));
      }
      const cards = join(cwd, "apps/web/src/whats-new");
      mkdirSync(cards, { recursive: true });
      expect(() => check("feature")).not.toThrow();
      expect(() => check(release)).toThrow("Add What's New cards");
      mkdirSync(join(cards, workspace.version.split("-")[0]));
      expect(() => check(release)).not.toThrow();
      const manifest = join(cwd, "packages/agents/package.json");
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      pkg.dependencies["@anthropic-ai/claude-agent-sdk"] = "invalid";
      writeFileSync(manifest, JSON.stringify(pkg));
      expect(() => check("feature")).toThrow("Update the Agent SDK pin");
      expect(() => checkPrInputs("pull_request", "docs", release, cwd)).not.toThrow();
      for (const event of ["push", "schedule", "workflow_dispatch"])
        expect(() => checkPrInputs(event, "code", release, cwd)).not.toThrow();
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("shares only a full run's first preview and rebuilds on a transfer failure", () => {
    const workflow = readFileSync(join(root, ".github/workflows/check.yml"), "utf8");
    const steps = workflow.split("    steps: &e2e-steps")[1].split("\n  e2e-2:")[0];
    const enabled = (step, shard, browser = "full", attempt = 1, flag = "") => {
      const expression = steps.split(`- id: ${step}\n`)[1].split("if: ")[1].split("\n")[0];
      return runInNewContext(expression, {
        github: { run_attempt: attempt },
        env: { SHARD: String(shard) },
        vars: { GRAM_SHARE_PREVIEW: flag },
        needs: { classify: { outputs: { browser } } },
      });
    };
    for (let i = 1; i <= 8; i++) {
      expect(enabled("preview", i)).toBe(i === 1);
      expect(enabled("shared-preview", i)).toBe(i !== 1);
      for (const step of ["preview", "shared-preview"]) {
        expect(enabled(step, i, "focused")).toBe(false);
        expect(enabled(step, i, "full", 2)).toBe(false);
        expect(enabled(step, i, "full", 1, "off")).toBe(false);
      }
    }
    expect(steps).toContain(
      "gram-preview-${{ github.run_id }}-${{ github.run_attempt }}-${{ github.sha }}",
    );
    expect(steps).toContain("name: *preview-name");
    expect(steps).toContain("digest-mismatch: error");
    expect(steps).toContain(
      "steps.preview.outcome == 'success' || steps.shared-preview.outcome == 'success'",
    );
    expect(steps).toContain('e2e --shard="$SHARD/8" --workers=1 --trace=on-first-retry');
    expect(steps).toContain("e2e:embed --trace=on-first-retry");
    const focused = steps.split("- id: shared-preview")[0];
    expect(focused).toContain("--forbid-only --retries=0");
    expect(focused).not.toContain("--trace=on-first-retry");
  });

  it("saves the extra browser shards and Linux packaging for PRs with passing static checks", () => {
    const workflow = readFileSync(join(root, ".github/workflows/check.yml"), "utf8");
    const job = (name) => workflow.split(`\n  ${name}:\n`)[1].split("\n\n")[0];
    for (const name of ["check-tests", "e2e-1"]) expect(job(name)).toContain("needs: classify");
    for (let i = 3; i <= 8; i++) {
      expect(job("e2e-" + i)).toContain("needs: [classify, check-static]");
      expect(job("e2e-" + i)).toContain("if: *wide-browser");
    }
    for (const name of ["e2e-2", "linux-package"]) {
      expect(job(name)).toContain("needs: [classify, check-static]");
      const expression = job(name)
        .split(">-\n")[1]
        .split("\n    runs-on:")[0]
        .replaceAll("needs.check-static", "needs.static");
      const run = (event_name, result, browser = "full", repo = "same", stopped = false) =>
        runInNewContext(expression, {
          github: {
            event_name,
            repository: "same",
            event: { pull_request: { head: { repo: { full_name: repo } } } },
          },
          needs: {
            static: { result },
            classify: { result: "success", outputs: { lanes: '["e2e","package"]', browser } },
          },
          cancelled: () => stopped,
          fromJSON: JSON.parse,
          contains: (lanes, lane) => lanes.includes(lane),
        });
      for (const result of ["skipped", "failure", "cancelled"])
        expect(run("pull_request", result)).toBe(false);
      expect(run("pull_request", "success")).toBe(true);
      expect(run("pull_request", "success", "full", "fork")).toBe(false);
      expect(run("pull_request", "success", "focused")).toBe(name === "linux-package");
      for (const event of ["push", "schedule", "workflow_dispatch"]) {
        expect(run(event, "failure")).toBe(true);
        expect(run(event, "success", "full", "same", true)).toBe(false);
      }
    }
  });
});
