import { globSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { configDefaults } from "vitest/config";

// A module reset cannot undo changes to native state. Keep those files, test doubles
// and custom environments in fresh workers.
const nativeState =
  /@(?:vitest|jest)-environment|node:module|\b(?:vi|spyOn|prototype|globalThis)\b|\b(?:global|vitest)\s*[.[]/;

// Fixture suites register cleanup hooks when their modules load.
// Allow read-only platform checks, but isolate other direct process access.
const fixtureIsolation = /\bprocess\b(?!\.(?:platform|pid|execPath|versions?)\b)/;
const defaultIsolation =
  /\b(?:process|navigator|localStorage|sessionStorage|setTimeout|setInterval|beforeEach|afterEach|beforeAll|afterAll)\b|\b(?:window|document)\s*[.[]|\bnode:|\b(?:Worker|fetch|import)\s*\(/;

export function nodeUnits(
  root,
  { include = ["src/**/*.test.ts"], fixtures = false, isolate = [], setupFiles = [] } = {},
) {
  const filePattern = fixtures ? /^[\w./-]+\.test\.(?:ts|mjs)$/ : /^[\w./-]+\.test\.ts$/;
  const isolation = fixtures ? fixtureIsolation : defaultIsolation;
  // Only opt in literal paths. The original globs still pick up every other file.
  const files = globSync(include, { cwd: root, exclude: configDefaults.exclude })
    .map((file) => file.split(sep).join("/"))
    .filter((file) => {
      // Some imports register native listeners outside the test file.
      if (isolate.includes(file)) return false;
      if (file.length > 1024 || !filePattern.test(file) || file.includes("..")) return false;
      const source = readFileSync(join(root, file), "utf8");
      return !nativeState.test(source) && !isolation.test(source);
    });
  // A glob per file makes discovery quadratic: every file is checked against every
  // pattern. Keep each brace group below the globber's pattern length limit.
  const units = [];
  for (let i = 0; i < files.length; i += 50) {
    const batch = files.slice(i, i + 50);
    if (batch.length === 1) units.push(batch[0]);
    else units.push(`{${batch.join(",")}}`);
  }
  return [
    {
      test: {
        name: "unit",
        include: units,
        isolate: false,
        setupFiles: [join(import.meta.dirname, "fresh-modules.mjs"), ...setupFiles],
        sequence: { setupFiles: "list" },
      },
    },
    {
      test: {
        name: "isolated",
        setupFiles,
        include,
        exclude: [...configDefaults.exclude, ...units],
      },
    },
  ];
}
