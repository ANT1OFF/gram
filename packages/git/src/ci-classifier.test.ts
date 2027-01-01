import { expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCUMENTATION_POLICY } from "./ci-policy.ts";

const DOCS = "kind=docs\nlanes=[]\n";
const laned = (selected: string[]) => `kind=code\nlanes=${JSON.stringify(selected)}\n`;
const FULL = `kind=code\nlanes=${JSON.stringify(["static", "tests", "macos", "package", "e2e"])}\n`;

it("the Actions entrypoint uses actual base policy/diff and defaults main/manual/errors to full", () => {
  const cwd = mkdtempSync(join(tmpdir(), "gram-ci-entrypoint-"));
  const script = fileURLToPath(new URL("../../../tools/classify-ci.mjs", import.meta.url));
  const git = (args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const output = join(cwd, "output");
  try {
    git(["init", "-q"]);
    git(["config", "user.name", "Synthetic CI"]);
    git(["config", "user.email", "ci@example.test"]);
    mkdirSync(join(cwd, ".gram"));
    writeFileSync(join(cwd, "README.md"), "initial prose\n");
    writeFileSync(join(cwd, ".gram/merge-ci.json"), "{}\n");
    git(["add", "."]);
    git(["commit", "-qm", "no documentation policy"]);
    const unpolicied = git(["rev-parse", "HEAD"]);
    writeFileSync(
      join(cwd, ".gram/merge-ci.json"),
      JSON.stringify({ documentationPolicy: DOCUMENTATION_POLICY }),
    );
    git(["commit", "-qam", "new policy"]);
    const base = git(["rev-parse", "HEAD"]);
    writeFileSync(join(cwd, "README.md"), "edited prose\n");
    git(["commit", "-qam", "prose"]);
    const head = git(["rev-parse", "HEAD"]);
    /** The event's merge of `b` and `h`, as Actions checks it out; `undefined` when git can't. */
    const mergeOf = (b: string, h: string) => {
      try {
        const tree = git(["merge-tree", "--write-tree", b, h]);
        return execFileSync("git", ["commit-tree", tree, "-p", b, "-p", h], {
          cwd,
          input: "event merge\n",
          encoding: "utf8",
          stdio: ["pipe", "pipe", "ignore"],
        }).trim();
      } catch {
        return undefined;
      }
    };
    /** Runs the classifier from the event's merge checkout, or from `checkout` instead. */
    const classify = (
      event: string,
      baseSha = base,
      headSha = head,
      {
        checkout,
        merge,
        pr = {},
      }: { checkout?: string; merge?: string; pr?: Record<string, string> } = {},
    ) => {
      const before = git(["rev-parse", "HEAD"]);
      const made = mergeOf(baseSha, headSha);
      const at = checkout ?? made ?? headSha;
      writeFileSync(output, "");
      try {
        if (/^[a-f0-9]{40}$/.test(at)) git(["checkout", "-q", "--detach", at]);
        execFileSync(process.execPath, [script], {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            CI_EVENT: event,
            CI_BASE: baseSha,
            CI_HEAD: headSha,
            CI_MERGE: merge ?? made ?? headSha,
            CI_HEAD_REF: "",
            CI_DRAFT: "",
            GRAM_PR_HEAVY: "",
            ...pr,
            GITHUB_OUTPUT: output,
          },
        });
      } finally {
        git(["checkout", "-q", "--detach", before]);
      }
      return readFileSync(output, "utf8");
    };
    expect(classify("pull_request")).toBe(DOCS);
    // Only the event's merge decides lanes: the branch alone, or a merge Actions didn't name, runs
    // every lane.
    expect(classify("pull_request", base, head, { checkout: head })).toBe(FULL);
    expect(classify("pull_request", base, head, { merge: "d".repeat(40) })).toBe(FULL);
    expect(classify("pull_request", base, head, { checkout: head, merge: head })).toBe(FULL);
    mkdirSync(join(cwd, "packages/server/src"), { recursive: true });
    writeFileSync(join(cwd, "packages/server/src/a.test.ts"), "export {};\n");
    git(["add", "packages"]);
    git(["commit", "-qm", "a test"]);
    expect(classify("pull_request", base, git(["rev-parse", "HEAD"]))).toBe(
      `kind=code\nlanes=${JSON.stringify(["static", "tests", "macos"])}\n`,
    );
    // The release metadata PR, while a draft, runs the static stages and Vitest; ready, its lanes.
    const tip = git(["rev-parse", "HEAD"]);
    const release = { CI_HEAD_REF: "release-please--branches--main" };
    expect(classify("pull_request", base, tip, { pr: { ...release, CI_DRAFT: "true" } })).toBe(
      laned(["static", "tests"]),
    );
    expect(classify("pull_request", base, tip, { pr: { ...release, CI_DRAFT: "false" } })).toBe(
      laned(["static", "tests", "macos"]),
    );
    expect(
      classify("pull_request", base, tip, { pr: { CI_HEAD_REF: "feat/x", CI_DRAFT: "true" } }),
    ).toBe(laned(["static", "tests", "macos"]));
    expect(classify("push", base, git(["rev-parse", "HEAD"]))).toBe(FULL);
    const pr = { CI_HEAD_REF: "feat/web" };
    const source = () => {
      writeFileSync(join(cwd, "packages/server/src/a.ts"), "export {};\n");
      git(["add", "packages"]);
      git(["commit", "-qm", "source"]);
      return git(["rev-parse", "HEAD"]);
    };
    expect(classify("pull_request", tip, source(), { pr })).toBe(FULL);
    git(["reset", "-q", "--hard", tip]);
    writeFileSync(
      join(cwd, ".gram/merge-ci.json"),
      readFileSync(new URL("../../../.gram/merge-ci.json", import.meta.url)),
    );
    git(["commit", "-qam", "enable focused PRs"]);
    const enabled = git(["rev-parse", "HEAD"]);
    const feature = source();
    expect(classify("pull_request", enabled, feature, { pr })).toBe(FULL + "browser=focused\n");
    expect(classify("pull_request", enabled, feature, { pr: release })).toBe(FULL);
    expect(classify("push", enabled, feature, { pr })).toBe(FULL);
    expect(classify("workflow_dispatch", enabled, feature, { pr })).toBe(FULL);
    // Supply a workspace graph on the base. Every selected job must use the
    // same list, and a schedule, release or unverified checkout must never use it.
    git(["reset", "-q", "--hard", enabled]);
    for (const [dir, manifest] of [
      ["apps/web", { name: "@gram/web" }],
      ["apps/desktop", { name: "@gram/desktop", dependencies: { "@gram/server": "*" } }],
      ["packages/server", { name: "@gram/server" }],
    ] as const) {
      mkdirSync(join(cwd, dir), { recursive: true });
      writeFileSync(join(cwd, dir, "package.json"), JSON.stringify(manifest));
    }
    git(["add", "apps", "packages"]);
    git(["commit", "-qm", "workspace dependencies"]);
    const parent = git(["rev-parse", "HEAD"]);
    const edit = source();
    expect(classify("pull_request", parent, edit, { pr })).toBe(
      FULL + "browser=focused\nprojects=desktop,server,tools\n",
    );
    expect(classify("pull_request", parent, edit, { pr, checkout: edit })).toBe(FULL);
    expect(classify("pull_request", parent, edit, { pr: release })).toBe(FULL);
    for (const event of ["push", "schedule", "workflow_dispatch"])
      expect(classify(event, parent, edit, { pr })).toBe(FULL);
    git(["reset", "-q", "--hard", parent]);
    mkdirSync(join(cwd, "apps/web/e2e"), { recursive: true });
    mkdirSync(join(cwd, "packages/server/src/github"), { recursive: true });
    writeFileSync(join(cwd, "apps/web/e2e/board.spec.ts"), "export {};\n");
    writeFileSync(join(cwd, "packages/server/src/github/budget.ts"), "export {};\n");
    git(["add", "apps", "packages"]);
    git(["commit", "-qm", "application and walkthrough"]);
    const mixed = git(["rev-parse", "HEAD"]);
    expect(classify("pull_request", parent, mixed, { pr })).toBe(
      laned(["static", "tests", "e2e"]) + "browser=focused\nspecs=board\n",
    );
    expect(classify("pull_request", parent, mixed, { pr: { ...pr, GRAM_PR_HEAVY: "off" } })).toBe(
      FULL,
    );
    expect(classify("pull_request", parent, mixed, { pr: release })).toBe(FULL);
    for (const event of ["push", "schedule", "workflow_dispatch"])
      expect(classify(event, parent, mixed, { pr })).toBe(FULL);
    git(["reset", "-q", "--hard", head]);
    expect(classify("pull_request", unpolicied)).toBe(FULL);
    expect(classify("push")).toBe(FULL);
    expect(classify("workflow_dispatch")).toBe(FULL);
    expect(classify("schedule")).toBe(FULL);
    expect(classify("pull_request", "c".repeat(40))).toBe(FULL);
    expect(classify("pull_request", "--invalid")).toBe(FULL);
    expect(classify("pull_request", base, base)).toBe(FULL);
    writeFileSync(join(cwd, ".gram/merge-ci.json"), "{}\n");
    git(["commit", "-qam", "policy edit"]);
    expect(classify("pull_request", base, git(["rev-parse", "HEAD"]))).toBe(FULL);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("the docs source step requires the actual event merge checkout and ordered base/head parents", () => {
  const cwd = mkdtempSync(join(tmpdir(), "gram-ci-source-"));
  const script = fileURLToPath(new URL("../../../tools/check-ci-source.mjs", import.meta.url));
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    git(["init", "-q"]);
    git(["config", "user.name", "Synthetic CI"]);
    git(["config", "user.email", "ci@example.test"]);
    writeFileSync(join(cwd, "README.md"), "base\n");
    git(["add", "."]);
    git(["commit", "-qm", "base"]);
    const base = git(["rev-parse", "HEAD"]);
    writeFileSync(join(cwd, "README.md"), "head\n");
    git(["commit", "-qam", "head"]);
    const head = git(["rev-parse", "HEAD"]);
    const tree = git(["rev-parse", "HEAD^{tree}"]);
    const merge = execFileSync("git", ["commit-tree", tree, "-p", base, "-p", head], {
      cwd,
      input: "event merge\n",
      encoding: "utf8",
    }).trim();
    const verify = (baseSha = base, headSha = head, mergeSha = merge) =>
      execFileSync(process.execPath, [script], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, CI_BASE: baseSha, CI_HEAD: headSha, CI_MERGE: mergeSha },
      });
    expect(() => verify()).toThrow(); // A PR head checkout is insufficient.
    git(["checkout", "--detach", merge]);
    expect(verify()).toBe("");
    expect(() => verify(head, base)).toThrow();
    expect(() => verify(base, head, head)).toThrow();
    expect(() => verify("--invalid")).toThrow();
    expect(() => verify("d".repeat(40))).toThrow();
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

const lane = (id: string) =>
  id === "docs"
    ? "docs"
    : id.startsWith("e2e-")
      ? "e2e"
      : id === "macos-package" || id === "linux-package"
        ? "package"
        : id === "check-static"
          ? "static"
          : id === "macos-tests"
            ? "macos"
            : "tests";
it("the qualification entrypoint passes only the lanes classify selected, every job accounted for", () => {
  const script = fileURLToPath(new URL("../../../tools/qualify-ci.mjs", import.meta.url));
  const ids = [
    "docs",
    "check-static",
    "check-tests",
    "macos-tests",
    "macos-package",
    "linux-package",
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((shard) => `e2e-${shard}`),
  ];
  const needs = (kind: string, lanes: string[], override: Record<string, unknown> = {}) => ({
    classify: { result: "success", outputs: { kind, lanes: JSON.stringify(lanes) } },
    ...Object.fromEntries(
      ids.map((id) => [
        id,
        {
          result: (kind === "docs" ? id === "docs" : lanes.includes(lane(id)))
            ? "success"
            : "skipped",
        },
      ]),
    ),
    ...override,
  });
  const qualify = (value: unknown, event = "pull_request", ref = "feat/web") =>
    execFileSync(process.execPath, [script], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI_EVENT: event, CI_HEAD_REF: ref, CI_NEEDS: JSON.stringify(value) },
    });
  const all = ["static", "tests", "macos", "package", "e2e"];
  const focused: Record<string, unknown> = needs("code", all, {
    classify: {
      result: "success",
      outputs: { kind: "code", lanes: JSON.stringify(all), browser: "focused" },
    },
    ...Object.fromEntries(
      ids.filter((id) => /^e2e-[2-8]$/.test(id)).map((id) => [id, { result: "skipped" }]),
    ),
  });
  expect(qualify(focused)).toContain("Qualified");
  expect(() => qualify(focused, "push")).toThrow();
  expect(() => qualify(focused, "workflow_dispatch")).toThrow();
  expect(() => qualify(focused, "pull_request", "release-please--branches--main")).toThrow();
  for (const result of ["skipped", "failure", "cancelled"])
    expect(() => qualify({ ...focused, "e2e-1": { result } })).toThrow();
  expect(() => qualify({ ...focused, "e2e-5": { result: "failure" } })).toThrow();
  delete focused["e2e-8"];
  expect(() => qualify(focused)).toThrow();
  expect(qualify(needs("code", all), "schedule")).toContain("Qualified");
  expect(() => qualify(needs("docs", []), "schedule")).toThrow();
  for (const omitted of all) {
    const partial = needs(
      "code",
      all.filter((candidate) => candidate !== omitted),
    );
    expect(() => qualify(partial, "schedule")).toThrow();
  }
  expect(qualify(needs("code", all))).toContain("Qualified");
  expect(qualify(needs("docs", []))).toContain("Qualified");
  expect(qualify(needs("code", ["static", "tests"]))).toContain("Qualified");
  expect(() => qualify(needs("code", ["static"], { "e2e-3": { result: "success" } }))).toThrow();
  expect(() => qualify(needs("code", all, { "e2e-3": { result: "skipped" } }))).toThrow();
  expect(() => qualify(needs("code", all, { "macos-tests": { result: "failure" } }))).toThrow();
  expect(() => qualify(needs("code", all, { "new-job": { result: "success" } }))).toThrow();
  const missing: Record<string, unknown> = needs("code", all);
  delete missing["e2e-8"];
  expect(() => qualify(missing)).toThrow();
  expect(() =>
    qualify(needs("code", all, { classify: { result: "success", outputs: { kind: "code" } } })),
  ).toThrow();
  expect(() => qualify({})).toThrow();
});
