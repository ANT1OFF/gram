import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";
import { focusedFiles, prParts, shadowResult, webReferences } from "./focus.mjs";

const suite = [
  "apps/web/src/thread/view.tsx",
  "apps/web/src/thread/controls.test.tsx",
  "apps/web/src/thread/sub/list.test.ts",
  "apps/web/src/theme/theme.css",
  "apps/web/src/theme/select.test.ts",
  "apps/web/src/panels/overview.test.tsx",
  "packages/server/src/git/diff.test.ts",
  "tools/check/affected.test.mjs",
];

describe("short PR selection", () => {
  it("keeps every changed area, changed tests and cross-project tools together", () => {
    expect(focusedFiles([suite[0], suite[3], suite[6]], suite)).toEqual([
      suite[4],
      suite[1],
      suite[2],
      suite[6],
      suite[7],
    ]);
    expect(focusedFiles([suite[6]], suite)).toEqual([suite[6], suite[7]]);
  });

  it("includes protected workflows and other web tests importing a changed module", () => {
    const registry = "apps/web/src/keyboard/registry.ts";
    const local = "apps/web/src/keyboard/key.test.ts";
    const approval = "apps/web/src/thread/approval-inline.test.tsx";
    const session = "apps/web/src/resume/reader.test.tsx";
    const tracked = [...suite, registry, local, approval, session];
    const planned = focusedFiles([registry], tracked);
    expect(planned).toEqual([local, approval, suite[7]]);
    const references = (names) => {
      expect(names).toEqual(["registry"]);
      return [session];
    };
    expect(focusedFiles([registry], tracked, references)).toEqual([
      local,
      session,
      approval,
      suite[7],
    ]);
    expect(focusedFiles([registry], tracked, () => undefined)).toBeUndefined();
    const many = Array.from({ length: 800 }, (_, i) => `apps/web/src/thread/t${i}.test.ts`);
    expect(focusedFiles([registry], [...tracked, ...many], () => many)).toBeUndefined();
  });

  it("never narrows a deletion, empty selection or an area without tests", () => {
    expect(focusedFiles([], suite)).toBeUndefined();
    expect(focusedFiles([suite[0], "apps/web/src/theme/deleted.ts"], suite)).toBeUndefined();
    expect(focusedFiles([suite[0]], [suite[0], suite[7]])).toBeUndefined();
  });

  it.each([
    "apps/web/src/test-setup.ts",
    "apps/web/src/api/thread.ts",
    "apps/web/src/panels/mcp-config.ts",
    "apps/web/src/palette/scope-commands.ts",
    "apps/web/src/thread/approve.tsx",
    "apps/web/src/thread/auth.ts",
    "apps/web/src/thread/request-model.ts",
    "apps/web/src/thread/request-cards.tsx",
    "apps/web/src/thread/example.fixture.json",
    "apps/web/package.json",
    "packages/server/src/runtime/runtime.ts",
    "packages/contracts/src/permissions.ts",
    "tools/check/run.mjs",
    "bun.lock",
  ])("keeps project coverage for a mixed change with %s", (path) => {
    expect(focusedFiles([suite[0], path], [...suite, path])).toBeUndefined();
  });

  it("returns large selections to the sharded plan", () => {
    const many = Array.from({ length: 800 }, (_, i) => `apps/web/src/thread/f${i}.test.ts`);
    expect(focusedFiles([suite[0]], [...suite, ...many])).toBeUndefined();
  });
});

it("retains every authoritative shard until focus is enabled", () => {
  const existing = ["--only static", "--only tests --shard 1/2", "--only tests --shard 2/2"];
  expect(prParts(existing, undefined, true)).toEqual(existing);
  expect(prParts(existing, ["a"], false)).toEqual([
    existing[0],
    existing[1] + " --shadow",
    existing[2] + " --shadow",
  ]);
  expect(prParts(existing, ["a"], true)).toEqual([existing[0], "--only tests --focus"]);
  expect(shadowResult(["a", "b"], ["b", "c", "d"], ["b", "d"])).toEqual({
    matched: 1,
    missed: ["d"],
  });
});

it.each([
  ["apps/desktop/src/main/app-icon.ts", "apps/desktop/src/main/boot.test.ts"],
  ["packages/shell/src/modules/fonts/main.ts", "packages/shell/src/preload.test.ts"],
  ["packages/themes/src/looks.ts", "packages/themes/src/color.test.ts"],
])("keeps all local tests for %s", (source, check) => {
  expect(focusedFiles([source], [...suite, source, check])).toContain(check);
});

it.each([
  "apps/desktop/src/main/ipc.ts",
  "packages/shell/src/modules/update/main.ts",
  "packages/themes/src/index.ts",
])("preserves shared runtime coverage for %s", (path) => {
  expect(focusedFiles([suite[0], path], [...suite, path])).toBeUndefined();
});

it.each([
  ["settings/fields.tsx", "settings/rows.test.tsx"],
  ["desktop/window-lights.ts", "desktop/inset.test.ts"],
])("follows readers before narrowing %s and keeps protected tests", (file, local) => {
  const source = "apps/web/src/" + file;
  const check = "apps/web/src/" + local;
  const approval = "apps/web/src/thread/approval-inline.test.tsx";
  const tracked = [...suite, source, check, approval];
  expect(focusedFiles([source], tracked, () => [suite[5]])).toEqual(
    [check, approval, suite[5], suite[7]].toSorted(),
  );
  expect(focusedFiles([source], tracked, () => undefined)).toBeUndefined();
});

it.each(["settings/workspace-page.tsx", "desktop/hosted-site-grant.ts", "desktop/open-thread.ts"])(
  "does not narrow runtime or policy code in %s",
  (path) => {
    const source = "apps/web/src/" + path;
    const local = "apps/web/src/" + path.split("/")[0] + "/local.test.ts";
    expect(focusedFiles([source], [...suite, source, local], () => [])).toBeUndefined();
  },
);

it("traces committed readers through aliases, cycles, barrel exports and dynamic imports", () => {
  const root = mkdtempSync(join(tmpdir(), "web-readers-"));
  const git = (...args) => execFileSync("git", args, { cwd: root });
  const source = (path, text) => {
    const file = join(root, "apps/web/src", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  try {
    git("init", "-q");
    source("settings/fields.tsx", "export const field = 1;");
    source("options/index.ts", 'export * from "@/settings/fields";');
    source("options/page.tsx", 'import "./loop"; export { field } from "./index.js";');
    source("options/loop.ts", 'import "./page";');
    source("panels/barrel.test.ts", 'import { field } from "../options";');
    source("panels/lazy.test.tsx", 'const lazy = () => import("@/options/loop");');
    source("panels/raw.test.ts", 'import.meta.glob("../**/*.tsx");');
    source("panels/loader.ts", "export const load = (name) => import(name);");
    source("panels/computed.test.ts", 'import "./loader";');
    source("panels/unrelated.test.ts", 'import { it } from "vitest";');
    const commit = () => {
      git("add", ".");
      git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "test");
    };
    commit();
    // Only the index remains, as on the sparse planning runner.
    rmSync(join(root, "apps"), { recursive: true });
    expect(webReferences(root, ["fields"]).toSorted()).toEqual([
      "apps/web/src/panels/barrel.test.ts",
      "apps/web/src/panels/computed.test.ts",
      "apps/web/src/panels/lazy.test.tsx",
      "apps/web/src/panels/raw.test.ts",
    ]);
    git("restore", ".");
    source("test-setup.ts", 'import "./options";');
    commit();
    expect(webReferences(root, ["fields"])).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
