// Only the short PR check opts in. Both the sparse planner and the runner
// compute this from Git's index, without interpolating filenames into a command.
import { spawnSync } from "node:child_process";
import { basename, dirname, extname, join } from "node:path/posix";
import { READS } from "./affected.mjs";
import { SECONDS_PER_SHARD } from "./parts.mjs";
import { secondsOf } from "./shards.mjs";

const test = /\.test\.(ts|tsx|mjs)$/;
const web =
  /^apps\/web\/src\/(companion|components|composer|dictation|inbox|keyboard|lib|motion|new-thread|orchestration|palette|panels|reviews|sidebar|theme|thread|usage|welcome|whats-new)\/.+\.(tsx?|css)$/;
// Other settings and desktop code can change account or device policy.
// Limit these two areas to presentation components and follow their readers.
const settings =
  /^apps\/web\/src\/(settings)\/(?:field-frame|fields|help-tip|settings-group|slot-glyph)\.tsx$/;
const desktop = /^apps\/web\/src\/(desktop)\/window-lights\.ts$/;
const protectedPath =
  /(?:access|approv|auth|broker|capabilit|clerk|consent|credential|egress|request|gateway|grant|identit|login|mcp|permission|policy|role|sandbox|scope|secret|security|session|sign-in|signature|token|trust)/i;

/**
 * Use all tests in each changed UI area, not just a similarly named file.
 * Missing tests, deletions, cross-workspace reads and unknown inputs keep
 * the affected-project plan. The full suite never uses this selection.
 */
export function focusedFiles(changed, tracked, references) {
  const known = new Set(tracked);
  const tests = tracked.filter((file) => test.test(file));
  const selected = new Set();
  const webModules = new Set();
  for (const file of changed) {
    if (!known.has(file) || READS.some(({ path }) => path.test(file))) return;
    if (file.endsWith(".md")) continue;
    if (test.test(file) && /^(apps|packages)\//.test(file)) {
      selected.add(file);
      continue;
    }
    if (/^apps\/web\/(e2e(?:-real|-embed)?\/.*\.spec\.ts|bundle-budgets\.json)$/.test(file))
      continue;
    // Native UI edits keep all tests for their own workspace. Updaters,
    // process management, IPC and other runtime changes use the full plan.
    const native =
      /^apps\/desktop\/src\/main\/(app-icon|companion-icon|companion-tray|acknowledgements)\.ts$/.test(
        file,
      )
        ? "apps/desktop/"
        : /^packages\/shell\/src\/modules\/(fonts|tray)\/main\.ts$/.test(file)
          ? "packages/shell/"
          : undefined;
    if (native) {
      const files = tests.filter((path) => path.startsWith(native));
      if (!files.length) return;
      for (const path of files) selected.add(path);
      continue;
    }
    if (
      /^packages\/themes\/src\/[a-z-]+\.ts$/.test(file) &&
      !protectedPath.test(file) &&
      !file.endsWith("/index.ts")
    ) {
      if (!tests.some((path) => path.startsWith("packages/themes/"))) return;
      for (const path of tests) {
        if (path.startsWith("packages/themes/") || path.startsWith("apps/web/src/theme/"))
          selected.add(path);
      }
      webModules.add("themes");
      continue;
    }
    const match = web.exec(file) ?? (references && (settings.exec(file) ?? desktop.exec(file)));
    if (!match || protectedPath.test(file)) return;
    const area = tests.filter((path) => path.startsWith(`apps/web/src/${match[1]}/`));
    if (!area.length) return;
    for (const path of area) selected.add(path);
    const stem = basename(file, extname(file));
    webModules.add(stem === "index" ? basename(dirname(file)) : stem);
  }
  if (!selected.size) return;
  // Keep the cross-project tools checks. Large selections still use the
  // normal project shards instead of putting a long tail on a single runner.
  for (const path of tests) {
    if (
      path.startsWith("tools/") ||
      (webModules.size && path.startsWith("apps/web/") && protectedPath.test(path))
    )
      selected.add(path);
  }
  if (references && webModules.size) {
    const paths = references([...webModules]);
    if (!paths) return;
    for (const path of paths) if (test.test(path)) selected.add(path);
  }
  if ([...selected].reduce((sum, file) => sum + secondsOf(file), 0) > SECONDS_PER_SHARD) return;
  return [...selected].toSorted();
}

// Treat a directory import and its explicit index as the same module.
const moduleOf = (path) => path.replace(/\.(?:tsx?|m?js|css)$/, "").replace(/\/index$/, "");

// The planner only checks out manifests. Inspect the same committed sources as
// the test worker. One index serves every changed module, including cycles.
export function webReferences(root, names) {
  const result = spawnSync(
    "git",
    [
      "grep",
      "-zE",
      "/|import[[:space:]]*\\(|require[[:space:]]*\\(|import\\.meta\\.glob|node:fs",
      "HEAD",
      "--",
      "apps/web/src/*.ts",
      "apps/web/src/*.tsx",
      "apps/web/scripts/*.mjs",
      "apps/web/src/*.css",
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) return;
  const reached = new Set();
  const readers = new Map();
  for (const line of result.stdout.split("\n")) {
    if (!line) continue;
    const [source, text, extra] = line.split("\0");
    if (!source.startsWith("HEAD:apps/web/") || text === undefined || extra !== undefined) return;
    const file = source.slice("HEAD:".length);
    // Keep the original direct text matches as well as raw file readers,
    // globs and dynamic loaders whose dependencies we cannot enumerate.
    if (
      (test.test(file) && names.some((name) => text.includes(`/${name}`))) ||
      /import\.meta\.glob|node:fs|\b(?:require|import)\s*\((?!\s*["'][^"']+["']\s*\))/.test(text)
    )
      reached.add(file);
    for (const [, path] of text.matchAll(
      /["'`](\.{1,2}\/[^"'`?#]*|@\/[^"'`?#]*|@gram\/themes)['"`?#]/g,
    )) {
      const key = moduleOf(
        path.startsWith("@/") ? join("apps/web/src", path.slice(2)) : join(dirname(file), path),
      );
      if (names.includes(basename(key))) reached.add(file);
      if (!readers.has(key)) readers.set(key, new Set());
      readers.get(key).add(file);
    }
  }
  // Set iteration visits added readers once. Only a setup file can affect
  // every test without being imported by any of them.
  for (const file of reached) {
    if (file === "apps/web/src/test-setup.ts") return;
    for (const reader of readers.get(moduleOf(file)) ?? []) reached.add(reader);
  }
  return [...reached].filter((file) => test.test(file));
}

// Evaluate both policies on the same files, SHA and environment. A shadow
// never replaces or adds to the affected project's jobs.
export function prParts(parts, selected, enabled) {
  if (!selected) return parts;
  if (enabled) return ["--only static", "--only tests --focus"];
  return parts.map((part) => (part.startsWith("--only tests") ? part + " --shadow" : part));
}

export function shadowResult(selection, files, failed) {
  const selected = new Set(selection);
  return {
    matched: files.filter((file) => selected.has(file)).length,
    missed: failed.filter((file) => !selected.has(file)),
  };
}
