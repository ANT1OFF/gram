import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { expect, it } from "vitest";

import { nodeUnits } from "./node-units.mjs";

it("keeps the project's original globs except for plain Node units", () => {
  const root = mkdtempSync(join(tmpdir(), "node-units-"));
  try {
    mkdirSync(join(root, "src"));
    const files = {
      "model.test.ts": 'import { expect, it } from "vitest";',
      "ui.test.ts": "// @vitest-environment happy-dom",
      "element.test.tsx": "",
      "clock.test.ts": "setTimeout(run, 5);",
      "env.test.ts": "process.env.DEBUG = 'true';",
      "host.test.ts": 'import { readFileSync } from "node:fs";',
      "mock.test.ts": 'vi.mock("./data");',
      "platform.test.ts": "process.platform === 'linux';",
      "patch.test.ts": "Object.defineProperty(process, 'platform', {});",
      "cwd.test.ts": "process.chdir(dir);",
      "stub.test.ts": "vi.stubGlobal('fetch', fake);",
      "builtin.test.ts": 'import { syncBuiltinESMExports } from "node:module";',
      "hook.test.ts": "afterEach(clear);",
      "import.test.ts": 'await import("./app");',
      "path[1].test.ts": "",
    };
    for (const [name, source] of Object.entries(files))
      writeFileSync(join(root, "src", name), source);
    writeFileSync(join(root, "outside.test.ts"), "");

    const include = ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"];
    const [units, isolated] = nodeUnits(root, { include, setupFiles: ["./setup.ts"] });
    expect(units.test.include).toEqual(["src/model.test.ts"]);
    expect(units.test.isolate).toBe(false);
    expect(units.test.setupFiles).toEqual([
      join(import.meta.dirname, "fresh-modules.mjs"),
      "./setup.ts",
    ]);
    expect(units.test.sequence.setupFiles).toBe("list");
    expect(isolated.test.include).toEqual(include);
    expect(isolated.test.isolate).not.toBe(false);
    expect(isolated.test.setupFiles).toEqual(["./setup.ts"]);
    expect(isolated.test.exclude).toContain("src/model.test.ts");
    for (const name of Object.keys(files).slice(1)) {
      expect(isolated.test.exclude).not.toContain(`src/${name}`);
    }

    const [fixtures] = nodeUnits(root, { fixtures: true });
    for (const name of Object.keys(files)) {
      const reusable = [
        "model.test.ts",
        "clock.test.ts",
        "host.test.ts",
        "platform.test.ts",
        "hook.test.ts",
        "import.test.ts",
      ].includes(name);
      expect(
        fixtures.test.include.some((glob) => matchesGlob(`src/${name}`, glob)),
        name,
      ).toBe(reusable);
    }

    mkdirSync(join(root, "scripts"));
    writeFileSync(
      join(root, "scripts", "node.test.mjs"),
      'import { readFileSync } from "node:fs";',
    );
    writeFileSync(join(root, "scripts", "mock.test.mjs"), 'vi.mock("./data");');
    const [scripts] = nodeUnits(root, { include: ["scripts/**/*.test.mjs"], fixtures: true });
    expect(scripts.test.include).toEqual(["scripts/node.test.mjs"]);

    const [without, privateWorkers] = nodeUnits(root, { isolate: ["src/model.test.ts"] });
    expect(without.test.include).toEqual([]);
    expect(privateWorkers.test.include).toEqual(["src/**/*.test.ts"]);
    expect(privateWorkers.test.exclude).not.toContain("src/model.test.ts");

    // Braces must preserve exact paths across directories, even past a batch boundary.
    mkdirSync(join(root, "src", "nested"));
    const more = Array.from({ length: 51 }, (_, i) => `src/nested/file-${i}.test.ts`);
    for (const file of more) writeFileSync(join(root, file), "it('ok', () => {});");
    const [batch, rest] = nodeUnits(root, { include });
    for (const file of [...more, "src/model.test.ts"]) {
      expect(batch.test.include.filter((glob) => matchesGlob(file, glob))).toHaveLength(1);
      expect(rest.test.exclude.some((glob) => matchesGlob(file, glob))).toBe(true);
    }
    expect(rest.test.exclude.some((glob) => matchesGlob("src/ui.test.ts", glob))).toBe(false);

    const [none, fallback] = nodeUnits(root, { include: ["scripts/**/*.test.mjs"] });
    expect(none.test.include).toEqual([]);
    expect(fallback.test.include).toEqual(["scripts/**/*.test.mjs"]);
    expect(fallback.test.exclude).not.toContain("src/model.test.ts");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
