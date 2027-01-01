// Which workspaces and Vitest projects a set of changed paths can affect, by the workspace
// dependency graph (package.json `@gram/*` dependencies and tsconfig project references).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

/** Root files every workspace builds or tests with: a change to one is a change to all. */
const GLOBAL = [
  /^package\.json$/,
  /^bun\.lock$/,
  /^bunfig\.toml$/,
  /^tsconfig(\.[\w-]+)?\.json$/,
  /^vitest\.config\.ts$/,
  /^\.oxlintrc\.json$/,
  /^\.oxfmtrc\.json$/,
  /^\.node-version$/,
  /^\.bun-version$/,
  /^\.npmrc$/,
  /^patches\//,
  /^tools\/oxlint\//,
  /^tools\/check\//,
];

/** Paths no Vitest project reads: prose and repository plumbing the static stages cover. */
const NO_TESTS = [/\.md$/, /^docs\//, /^\.github\//, /^\.gram\//, /^\.agents\//, /^\.claude\//];

/**
 * Files a workspace reads from outside those it uses, by path. affected.test.mjs fails on a read
 * this table lacks.
 */
export const READS = [
  { path: /^\.gram\/merge-ci\.json$/, by: ["packages/git"] },
  {
    path: /^apps\/web\/src\/thread\/[\w-]+\.fixture\.json$/,
    by: ["packages/server"],
  },
  { path: /^apps\/web\/(public(\/|$)|scripts\/dev-ports\.mjs$)/, by: ["apps/desktop"] },
  { path: /^packages\/agents\/fixtures\/claude\//, by: ["packages/contracts"] },
  { path: /^docs\/orchestration\/playbooks\//, by: ["packages/server", "apps/desktop"] },
  { path: /^tools\/(classify-ci|check-ci-source|qualify-ci)\.mjs$/, by: ["packages/git"] },
  { path: /^tools\/notices\//, by: ["apps/desktop", "apps/web"] },
  { path: /^tools\/sherpa-onnx(\/|$)/, by: ["apps/desktop"] },
  { path: /^packages\/shell\/src\/modules\/agent-browser\//, by: ["packages/server"] },
];

/** Every workspace: its directory, package name, Vitest project and the workspaces it uses. */
export function workspaces(root) {
  const list = [];
  for (const group of ["apps", "packages"]) {
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = `${group}/${entry.name}`;
      const manifestPath = join(root, dir, "package.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const deps = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter(
        (name) => name.startsWith("@gram/"),
      );
      let references = [];
      const tsconfigPath = join(root, dir, "tsconfig.json");
      if (existsSync(tsconfigPath)) {
        let tsconfig;
        try {
          tsconfig = JSON.parse(readFileSync(tsconfigPath, "utf8"));
        } catch (error) {
          // Read silently, a comment would drop the project references and with them the
          // workspaces a change reaches.
          throw new Error(
            `${relative(root, tsconfigPath)} must be plain JSON, without comments or trailing commas, so the affected-projects graph can read its references: ${error instanceof Error ? error.message : error}`,
            { cause: error },
          );
        }
        references = (tsconfig.references ?? []).map((ref) =>
          relative(root, join(root, dir, ref.path)),
        );
      }
      list.push({ dir, name: manifest.name, project: entry.name, deps, references });
    }
  }
  const byName = new Map(list.map((ws) => [ws.name, ws]));
  return list.map((ws) => ({
    ...ws,
    uses: [
      ...new Set([
        ...ws.deps.flatMap((name) => (byName.has(name) ? [byName.get(name).dir] : [])),
        ...ws.references.filter((dir) => list.some((other) => other.dir === dir)),
      ]),
    ],
  }));
}

/**
 * What `changed` (repository-relative paths) affects: `all` when a shared root file changed,
 * otherwise the changed workspaces and everything that depends on them, and the Vitest projects
 * to run (the workspaces' plus `tools` for tool sources).
 */
export function affected(changed, graph) {
  const global = changed.filter((path) => GLOBAL.some((pattern) => pattern.test(path)));
  if (global.length > 0) {
    return {
      all: true,
      reason: `shared ${global.length === 1 ? "file" : "files"} ${global.slice(0, 3).join(", ")}`,
      workspaces: graph.map((ws) => ws.dir),
      projects: [...graph.map((ws) => ws.project), "tools"],
    };
  }
  const direct = new Set();
  let tools = false;
  const unowned = [];
  const readers = new Set();
  for (const path of changed) {
    for (const { path: read, by } of READS)
      if (read.test(path)) by.forEach((dir) => readers.add(dir));
    const owner = graph.find((ws) => path.startsWith(`${ws.dir}/`));
    if (owner !== undefined) direct.add(owner.dir);
    else if (path.startsWith("tools/")) tools = true;
    else if (!NO_TESTS.some((pattern) => pattern.test(path))) unowned.push(path);
  }
  // A source outside every workspace may be read by any test: run them all rather than guess.
  if (unowned.length > 0) {
    return {
      all: true,
      reason: `unowned ${unowned.slice(0, 3).join(", ")}`,
      workspaces: graph.map((ws) => ws.dir),
      projects: [...graph.map((ws) => ws.project), "tools"],
    };
  }
  const closure = new Set([...direct, ...readers]);
  for (let grew = true; grew;) {
    grew = false;
    for (const ws of graph) {
      if (!closure.has(ws.dir) && ws.uses.some((dir) => closure.has(dir))) {
        closure.add(ws.dir);
        grew = true;
      }
    }
  }
  const chosen = graph.filter((ws) => closure.has(ws.dir));
  return {
    all: false,
    direct: [...direct],
    workspaces: chosen.map((ws) => ws.dir),
    projects: [...chosen.map((ws) => ws.project), ...(tools ? ["tools"] : [])],
  };
}

// The public PR jobs keep their fixed shard counts on both platforms. Only
// regular source files can narrow the inventory. Always run the tool audits,
// including the check for undeclared reads between workspaces.
const product =
  /^(?:apps\/(?:web|desktop)|packages\/(?:agents|server|shell|themes))\/src\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:tsx?|css)$/;
const companion = /^(?:apps\/web\/e2e(?:-real)?\/[\w/-]+\.spec\.tsx?|docs\/[\w/-]+\.md)$/;
const sensitive =
  /(?:^|[./_-])(?:access|approv\w*|auth\w*|broker|capabilit\w*|consent|credential\w*|egress|gateway|grants?|identit\w*|login|mcp|migration\w*|oauth\w*|permission\w*|persistence|policy|roles?|sandbox\w*|scopes?|secrets?|security|session\w*|sign-in|signature\w*|tokens?|trust)(?:$|[./_-])/i;

export function prProjects(raw, graph, focusedSpecs = false) {
  const records = raw.split("\0");
  if (records.pop() !== "" || !records.length || records.length % 2) return;
  const paths = [];
  for (let i = 0; i < records.length; i += 2) {
    const path = records[i + 1];
    if (
      !/^:(?:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M|000000 100644 0{40} [a-f0-9]{40} A)$/.test(
        records[i],
      ) ||
      (!product.test(path) && !companion.test(path)) ||
      sensitive.test(path) ||
      path.endsWith(".d.ts")
    )
      return;
    paths.push(path);
  }
  if (
    !paths.some(
      (path) =>
        product.test(path) || (focusedSpecs && /^apps\/web\/e2e\/[\w-]+\.spec\.ts$/.test(path)),
    )
  )
    return;
  const scope = affected(paths, graph);
  if (scope.all || !scope.projects.length || scope.projects.length === graph.length) return;
  if (scope.projects.some((name) => !/^[\w-]+$/.test(name))) return;
  return [...scope.projects, "tools"].toSorted().join(",");
}
