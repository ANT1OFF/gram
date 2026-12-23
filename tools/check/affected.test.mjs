import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { affected, READS, workspaces } from "./affected.mjs";
import { checkParts, testFiles } from "./parts.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const graph = workspaces(root);
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((path) => path !== "");

const reached = (start) => {
  const dirs = new Set([start]);
  for (const dir of dirs) graph.find((ws) => ws.dir === dir)?.uses.forEach((d) => dirs.add(d));
  return dirs;
};

const workspaceOf = (path) => graph.find((ws) => path.startsWith(`${ws.dir}/`));

const leaves = (target, uses) =>
  !target.startsWith("node_modules") &&
  ![...uses].some((dir) => `${target}/`.startsWith(`${dir}/`));

/**
 * The sources with a quoted `../` path that leads outside the workspaces theirs uses. One `git
 * grep` finds them, since reading every source took over five seconds on a busy runner.
 */
const leaving = new Set(
  execFileSync(
    "git",
    ["grep", "-zIE", "[\"'`]\\.\\./", "--", "*.ts", "*.tsx", "*.mts", "*.mjs", "*.cjs"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\n")
    .filter((line) => line !== "")
    .flatMap((line) => {
      const [path, text] = line.split("\0");
      const own = workspaceOf(path);
      if (own === undefined || /\.perf\.test\.ts$|\/e2e\//.test(path)) return [];
      const uses = reached(own.dir);
      const out = [...text.matchAll(/["'`](\.\.\/[^"'`$]*)/g)].some(([, spec]) =>
        leaves(normalize(join(dirname(path), spec)), uses),
      );
      return out ? [path] : [];
    }),
);

describe("affected projects", () => {
  it("reads the workspace graph from manifests and project references", () => {
    const server = graph.find((ws) => ws.dir === "packages/server");
    expect(server?.uses).toEqual(
      expect.arrayContaining(["packages/agents", "packages/contracts", "packages/git"]),
    );
    // apps/web references packages/shell in its tsconfig without a manifest dependency.
    expect(graph.find((ws) => ws.dir === "apps/web")?.uses).toContain("packages/shell");
  });

  it("refuses a tsconfig it can't read rather than losing its references", () => {
    const dir = mkdtempSync(join(tmpdir(), "gram-affected-"));
    try {
      mkdirSync(join(dir, "packages"));
      mkdirSync(join(dir, "apps/web"), { recursive: true });
      writeFileSync(join(dir, "apps/web/package.json"), '{ "name": "@gram/web" }');
      writeFileSync(
        join(dir, "apps/web/tsconfig.json"),
        '{ "compilerOptions": {\n    // a comment\n  }, "references": [] }',
      );
      expect(() => workspaces(dir)).toThrow(/apps\/web\/tsconfig.json must be plain JSON/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs a changed workspace and every workspace that depends on it", () => {
    expect(affected(["apps/web/src/a.tsx"], graph)).toMatchObject({
      all: false,
      projects: ["web"],
    });
    expect(affected(["packages/server/src/a.ts"], graph).projects.toSorted()).toEqual([
      "desktop",
      "server",
    ]);
    const contracts = affected(["packages/contracts/src/a.ts"], graph).projects;
    expect(contracts).toEqual(
      expect.arrayContaining(["web", "server", "agents", "git", "desktop"]),
    );
    expect(contracts).not.toContain("themes");
  });

  it("runs only the tools project for tool sources and nothing for prose", () => {
    expect(affected(["tools/release-rc/rc.mjs"], graph).projects).toEqual(["tools"]);
    expect(
      affected(["docs/VERIFICATION.md", ".github/workflows/check.yml"], graph).projects,
    ).toEqual([]);
  });

  it("runs everything for shared root files and for sources outside every workspace", () => {
    for (const path of ["bun.lock", "package.json", "tsconfig.base.json", "patches/x.patch"])
      expect(affected([path], graph)).toMatchObject({ all: true });
    expect(affected(["scripts/new-root-script.mjs"], graph)).toMatchObject({ all: true });
    expect(affected(["tools/check/run.mjs"], graph)).toMatchObject({ all: true });
  });

  it("runs a workspace whose tests read a changed file outside those it uses", () => {
    expect(affected(["docs/orchestration/playbooks/a.md"], graph).projects.toSorted()).toEqual([
      "desktop",
      "server",
    ]);
    expect(
      affected(["apps/web/src/thread/codex-tool-display.fixture.json"], graph).projects.toSorted(),
    ).toEqual(["desktop", "server", "web"]);
  });

  it("knows every file a workspace reads outside those it uses", () => {
    const missing = [];
    let reads = 0;
    for (const path of leaving) {
      const own = workspaceOf(path);
      const uses = reached(own.dir);
      const text = readFileSync(join(root, path), "utf8");
      const named = /(?:new URL\(|import\.meta\.dirname,|from|import\()\s*["'`](\.\.\/[^"'`$]*)/g;
      for (const [, spec] of text.matchAll(named)) {
        const target = normalize(join(dirname(path), spec));
        if (!leaves(target, uses)) continue;
        reads += 1;
        const listed = READS.some(
          ({ path: read, by }) => read.test(target) && by.includes(own.dir),
        );
        if (!listed && !affected([target], graph).all) missing.push(`${path} reads ${target}`);
      }
    }
    expect(reads).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });
});

describe("the check's CI jobs", () => {
  const counts = new Map([
    ["web", 640],
    ["server", 800],
    ["desktop", 50],
    ["tools", 30],
  ]);

  it("are the static stages and four shards of everything", () => {
    expect(checkParts({ all: true }, counts)).toEqual([
      "--only static",
      "--only tests --shard 1/4",
      "--only tests --shard 2/4",
      "--only tests --shard 3/4",
      "--only tests --shard 4/4",
    ]);
  });

  it("hold only the affected projects and the tools, over as many shards as they fill", () => {
    expect(checkParts({ all: false, projects: ["web"] }, counts)).toEqual([
      "--only static",
      "--only tests --shard 1/2 --projects web,tools",
      "--only tests --shard 2/2 --projects web,tools",
    ]);
    expect(checkParts({ all: false, projects: ["tools"] }, counts)).toEqual([
      "--only static",
      "--only tests --shard 1/1 --projects tools",
    ]);
    expect(checkParts({ all: false, projects: ["web", "server", "desktop"] }, counts)).toHaveLength(
      5,
    );
    expect(checkParts({ all: false, projects: [] }, counts)).toEqual(["--only static"]);
  });

  it("count every project's test files", () => {
    const found = testFiles(tracked, graph);
    for (const project of [...graph.map((ws) => ws.project), "tools"])
      expect(found.get(project), project).toBeGreaterThan(0);
  });
});
