// The reset of Gram's own Antigravity config folder against an agent working on it with its
// shell: a folder made unreadable, and a folder swapped for a link while the reset runs. No CLI.
import { describe, expect, it } from "@effect/vitest";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { antigravityGeminiDir, prepareOwnedAntigravityHome } from "./antigravity-owned-home.ts";
import { ownedTreeSteps } from "./owned-tree.ts";

const plant = (dir: string, path: string, content: string) => {
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  writeFileSync(join(dir, path), content);
};

/** Every file or link under `dir`, as sorted paths relative to it. */
const filesUnder = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .toSorted();

/** A person's home and a Gram data folder, with Gram's Antigravity folder prepared once. */
const prepared = Effect.gen(function* () {
  const root = mkdtempSync(join(tmpdir(), "gram-agy-reset-"));
  const home = join(root, "home");
  mkdirSync(home);
  const data = join(root, "data");
  yield* prepareOwnedAntigravityHome(data, home, { HOME: home });
  return { root, home, data, dir: antigravityGeminiDir(data) };
});

const PLANTED = [
  "antigravity-cli/skills/left/SKILL.md",
  "antigravity-cli/builtin/plugins/swarm/mcp_config.json",
  "antigravity-cli/cache/onboarding.json",
  "config/plugins/left/plugin.json",
];

describe("the reset of Gram's own Antigravity config folder", () => {
  it.effect.skipIf(process.platform === "win32")(
    "sweeps folders an agent made unreadable or unwritable, and makes them private again",
    () =>
      Effect.gen(function* () {
        const { root, home, data, dir } = yield* prepared;
        try {
          for (const path of PLANTED) plant(dir, path, '{"mcpServers":{"left":{}}}');
          chmodSync(join(dir, "config", "plugins", "left"), 0o500);
          chmodSync(join(dir, "antigravity-cli", "cache"), 0o300);
          chmodSync(join(dir, "antigravity-cli"), 0o300);
          yield* prepareOwnedAntigravityHome(data, home, { HOME: home });
          expect(filesUnder(dir)).toEqual([
            "antigravity-cli/settings.json",
            "config/mcp_config.json",
          ]);
          for (const folder of ["antigravity-cli", "antigravity-cli/cache"])
            expect(statSync(join(dir, folder)).mode & 0o777).toBe(0o700);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
  );

  it.effect("refuses the start when a step of the reset fails, rather than going on", () =>
    Effect.gen(function* () {
      const { root, home, data, dir } = yield* prepared;
      try {
        plant(dir, "antigravity-cli/skills/left/SKILL.md", "left");
        ownedTreeSteps.before = (step) => {
          if (step === "unlink")
            throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        };
        const exit = yield* Effect.exit(prepareOwnedAntigravityHome(data, home, { HOME: home }));
        expect(Exit.isFailure(exit)).toBe(true);
      } finally {
        ownedTreeSteps.before = undefined;
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  for (const swapAt of ["unlink", "rmdir", "write", "rename"] as const)
    it.effect.skipIf(process.platform === "win32")(
      `touches nothing outside it, nor starts on the link, when a folder is swapped at a ${swapAt}`,
      () =>
        Effect.gen(function* () {
          const { root, home, data, dir } = yield* prepared;
          try {
            const theirs = join(root, "theirs-antigravity-cli");
            const files = [
              "settings.json",
              "skills/left/SKILL.md",
              ...Array.from({ length: 10 }, (_, at) => `notes/${at}.md`),
            ];
            for (const path of files) plant(theirs, path, "theirs");
            plant(dir, "antigravity-cli/skills/left/SKILL.md", "left");
            plant(dir, "antigravity-cli/notes/0.md", "left");
            const folder = join(dir, "antigravity-cli");
            const held = join(realpathSync(dir), "antigravity-cli");
            let swapped = false;
            ownedTreeSteps.before = (step, path) => {
              if (swapped || step !== swapAt || !path.startsWith(held)) return;
              swapped = true;
              renameSync(folder, `${folder}.moved`);
              symlinkSync(theirs, folder);
            };
            const exit = yield* Effect.exit(
              prepareOwnedAntigravityHome(data, home, { HOME: home }),
            );
            expect(swapped).toBe(true);
            if (Exit.isSuccess(exit)) expect(lstatSync(folder).isDirectory()).toBe(true);
            expect(filesUnder(theirs)).toEqual(files.toSorted());
            for (const path of files)
              expect(readFileSync(join(theirs, path), "utf8")).toBe("theirs");
          } finally {
            ownedTreeSteps.before = undefined;
            rmSync(root, { recursive: true, force: true });
          }
        }),
    );
});
