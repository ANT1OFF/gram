import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALLOWLISTS } from "./allowlists.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const rule = "gram/narrow-subscriptions";

const lintEach = (sources, extension = ".tsx", names) => {
  const dir = mkdtempSync(join(tmpdir(), "gram-narrow-rule-"));
  try {
    const files = sources.map((source, i) => {
      const file = join(dir, names?.[i] ?? `fixture-${i}${extension}`);
      writeFileSync(file, source);
      return file;
    });
    const config = join(dir, "oxlint.json");
    writeFileSync(
      config,
      JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [join(root, "tools/oxlint/gram.mjs")],
        rules: { [rule]: "error" },
      }),
    );
    const result = spawnSync(
      process.execPath,
      [
        join(root, "node_modules/oxlint/bin/oxlint"),
        "--config",
        config,
        "--format",
        "json",
        ...files,
      ],
      { encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024 },
    );
    if (result.error) throw result.error;
    const output = JSON.parse(result.stdout);
    expect(result.status, result.stderr).toBe(output.diagnostics.length ? 1 : 0);
    return files.map((file) =>
      output.diagnostics.filter((d) => resolve(dir, d.filename) === file || d.filename === file),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const lint = (source, extension = ".tsx") => lintEach([source], extension)[0];

describe("narrow-subscriptions", () => {
  it("flags bare s.byId, no-selector useThreadsStore, Object.values(s.byId), and whole-ledger hooks", () => {
    const found = lint(`
      import { useShallow } from "zustand/react/shallow";
      import { useThreadsStore } from "@/stores/threads";
      import { useOrchestratorLedger, useOrchestratorLedgers } from "@/orchestration/use-orchestration";

      export function Row({ workspaceId, ids }) {
        const whole = useThreadsStore();
        const byId = useThreadsStore((s) => s.byId);
        const byIdBlock = useThreadsStore((s) => { return s.byId; });
        const values = useThreadsStore(useShallow((s) => Object.values(s.byId)));
        const ledger = useOrchestratorLedger(workspaceId);
        const ledgers = useOrchestratorLedgers(ids);
        return [whole, byId, byIdBlock, values, ledger, ledgers];
      }
    `);
    expect(found.map((d) => d.labels[0].span.line)).toEqual([7, 8, 9, 10, 11, 12]);
  });

  it("allows narrow thread selectors, slice hooks, imperative getState, and ledger select hooks", () => {
    expect(
      lint(`
        import { useShallow } from "zustand/react/shallow";
        import { useThreadTitle, useThreadStatus, useThreadGit } from "@/stores/thread-selectors";
        import { useThreadsStore } from "@/stores/threads";
        import {
          selectQuietLedger,
          useOrchestratorLedgerSelect,
          useOrchestratorLedgersSelect,
        } from "@/orchestration/use-orchestration";

        export function Row({ threadId, workspaceId, ids }) {
          const title = useThreadTitle(threadId);
          const status = useThreadStatus(threadId);
          const git = useThreadGit(threadId);
          const meta = useThreadsStore((s) => s.meta);
          const one = useThreadsStore((s) => s.byId[threadId]?.status);
          const snoozed = useThreadsStore(
            useShallow((s) => Object.values(s.meta).filter((m) => m.snoozedUntil !== undefined).map((m) => m.id)),
          );
          const imperative = useThreadsStore.getState().byId;
          const selected = useOrchestratorLedgerSelect(workspaceId, (l) => l.features.length);
          const quiet = useOrchestratorLedgersSelect(ids, selectQuietLedger);
          return [title, status, git, meta, one, snoozed, imperative, selected, quiet];
        }
      `),
    ).toEqual([]);
  });

  it("matches every pending count in ALLOWLISTS so the list only shrinks", () => {
    const pending = Object.entries(ALLOWLISTS["narrow-subscriptions"].pending);
    const results = lintEach(
      pending.map(([file]) => readFileSync(join(root, file), "utf8")),
      ".tsx",
      pending.map(([file], i) => `pending-${i}${extname(file)}`),
    );
    pending.forEach(([file, expected], i) => {
      expect(results[i].length, file).toBe(expected);
    });
  });

  it("activates gram/narrow-subscriptions in apps/web/src", () => {
    const probe = join(root, "apps/web/src", `.gram-narrow-probe-${process.pid}.tsx`);
    writeFileSync(
      probe,
      'import { useThreadsStore } from "@/stores/threads";\nexport const f = () => useThreadsStore((s) => s.byId);\n',
    );
    try {
      const result = spawnSync(
        process.execPath,
        [join(root, "node_modules/oxlint/bin/oxlint"), "--format", "json", probe],
        { cwd: root, encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" },
      );
      if (result.error) throw result.error;
      const codes = JSON.parse(result.stdout).diagnostics.map((d) => d.code);
      expect(codes).toContain("gram(narrow-subscriptions)");
    } finally {
      rmSync(probe, { force: true });
    }
  });
});
