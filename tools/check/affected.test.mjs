import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { affected, prProjects, READS, workspaces } from "./affected.mjs";
import { checkParts, fixtureFlag, testSeconds, TOOL_FIXTURES } from "./parts.mjs";
import { SHARDS } from "./shards.mjs";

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

  it("runs the Git classifier for the merge policy alone", () => {
    expect(affected([".gram/merge-ci.json"], graph)).toMatchObject({
      all: false,
      projects: expect.arrayContaining(["git"]),
    });
    expect(affected([".gram/other.json"], graph).projects).toEqual([]);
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
  const seconds = new Map([
    ["web", 2500],
    ["server", 5800],
    ["desktop", 100],
    ["tools", 90],
  ]);

  it("are the static stages and every shard of everything", () => {
    expect(checkParts({ all: true }, seconds)).toEqual([
      "--only static",
      ...Array.from({ length: SHARDS }, (_, i) => `--only tests --shard ${i + 1}/${SHARDS}`),
    ]);
  });

  it("packs a limited runner pool without dropping static checks or projects", () => {
    expect(checkParts({ all: true }, seconds, 2)).toEqual([
      "--only static",
      "--only tests --shard 1/2",
      "--only tests --shard 2/2",
    ]);
    expect(checkParts({ all: false, projects: ["web"] }, seconds, 1)).toEqual([
      "--only static",
      "--only tests --shard 1/1 --projects web,tools",
    ]);
    for (const limit of [0, -1, NaN, 1.5, SHARDS + 1])
      expect(() => checkParts({ all: true }, seconds, limit)).toThrow("--max-shards");
  });

  it("hold only the affected projects and the tools, over as many shards as they fill", () => {
    expect(checkParts({ all: false, projects: ["web"] }, seconds)).toEqual([
      "--only static",
      "--only tests --shard 1/2 --projects web,tools",
      "--only tests --shard 2/2 --projects web,tools",
    ]);
    expect(checkParts({ all: false, projects: ["tools"] }, seconds)).toEqual([
      "--only static",
      "--only tests --shard 1/1 --projects tools",
    ]);
    const most = new Map([["server", 1_000_000]]);
    expect(checkParts({ all: false, projects: ["server"] }, most)).toHaveLength(SHARDS + 1);
    expect(checkParts({ all: false, projects: [] }, seconds)).toEqual(["--only static"]);
  });

  it("count every project's test files by their time", () => {
    const found = testSeconds(tracked, graph);
    for (const project of [...graph.map((ws) => ws.project), "tools"])
      expect(found.get(project), project).toBeGreaterThan(0);
  });
});

describe("product-only PRs", () => {
  const server = "packages/server/src/http/server.ts";
  const docs = "docs/DOCKER.md";
  const web = "apps/web/src/panels/overview.tsx";
  const ordinary = [server, docs, web];

  it("omits only existing tool fixtures with unambiguous project paths", () => {
    for (const file of TOOL_FIXTURES.get("--omit-synthetic-and-stable")) {
      expect(tracked).toContain("tools/" + file);
    }
    expect(fixtureFlag(ordinary, ordinary)).toBe("--omit-synthetic-and-stable");
    expect(fixtureFlag([server], tracked)).toBe("--omit-synthetic-and-stable");
    expect(fixtureFlag([server], [server, "packages/server/check/slots.test.mjs"])).toBeUndefined();
    expect(fixtureFlag(ordinary, [server, docs])).toBeUndefined();
    expect(fixtureFlag([], ordinary)).toBeUndefined();
  });

  it("prices only selected tools and gives every shard the same flag", () => {
    const scope = { all: false, projects: ["web"] };
    const totals = new Map([
      ["web", 2067],
      ["tools", 218],
    ]);
    expect(checkParts(scope, totals, 4)).toHaveLength(3);
    expect(checkParts(scope, totals, 4, fixtureFlag(ordinary, ordinary))).toEqual([
      "--only static",
      "--only tests --shard 1/1 --projects web,tools --omit-synthetic-and-stable",
    ]);
  });

  it.each([
    "apps/web/src/whats-new/0.1.0/card.ts",
    "apps/desktop/src/main/update/native-feed.ts",
    "packages/shell/src/modules/update/native-release.ts",
    "packages/contracts/src/untyped-fields.ts",
    "packages/git/src/release-signature.ts",
  ])("keeps the real release exercise for %s", (path) => {
    const paths = [...ordinary, path];
    expect(fixtureFlag(paths, paths)).toBe("--omit-synthetic");
  });

  it.each([
    "tools/release-stable/stable.test.mjs",
    "docs/orchestration/playbooks/one.md",
    "tools/check/run.mjs",
    "packages/server/package.json",
    "bun.lock",
    "unowned.ts",
  ])("retains all fixtures when %s also changes", (path) => {
    const paths = [...ordinary, path];
    expect(fixtureFlag(paths, paths)).toBeUndefined();
  });
});

const edit = (path, mode = "100644 100644", status = "M") =>
  `:${mode} ${"1".repeat(40)} ${"2".repeat(40)} ${status}\0${path}\0`;

describe("public PR project selection", () => {
  const web = edit("apps/web/src/thread/item.tsx");
  const server = edit("packages/server/src/runtime/message-queue.ts");
  it("keeps all consumers, explicit readers and cross-workspace tool audits", () => {
    expect(prProjects(edit("apps/web/e2e/tour.spec.ts"), graph, true)).toBe("tools,web");
    expect(prProjects(edit("apps/web/e2e/gateways.spec.ts"), graph)).toBeUndefined();
    expect(prProjects(web + edit("apps/web/e2e/tour.spec.ts"), graph)).toBe("tools,web");
    expect(prProjects(web + server, graph)).toBe("desktop,server,tools,web");
    expect(prProjects(edit("packages/shell/src/modules/agent-browser/control.ts"), graph)).toBe(
      "desktop,server,shell,tools,web",
    );
  });

  it("leaves the complete suite for uncertain inputs and sensitive changes", () => {
    for (const other of [
      "bun.lock",
      "tools/check/affected.mjs",
      ".github/workflows/check.yml",
      "apps/desktop/package.json",
      "apps/web/src/globals.d.ts",
      "packages/server/src/runtime/session-policy.ts",
      "packages/server/src/persistence/store.ts",
      "packages/contracts/src/index.ts",
      "packages/git/src/ci-policy.ts",
      "apps/web/src/approval.test.ts",
      "apps/web/src/theme.ts\nother",
      "packages/server/src/index.ts\0",
    ])
      expect(prProjects(web + edit(other), graph), other).toBeUndefined();
    for (const raw of [
      "",
      web.slice(0, -1),
      web + "trailing",
      web + "extra\0",
      edit("docs/manual.md"),
      edit("apps/web/src/a.ts", "100644 000000", "D"),
      edit("apps/web/src/a.ts", "100644 120000", "T"),
      edit("apps/web/src/a.ts", "100644 100644", "R100"),
    ])
      expect(prProjects(raw, graph), raw).toBeUndefined();
  });
});
