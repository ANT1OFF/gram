import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendOutwardLog, outwardStarts } from "./outward-log.ts";

const shell = (command: string) => outwardStarts("Bash", { command });

describe("outwardStarts", () => {
  it("names a push's branch only when its line does", () => {
    expect(shell("git push origin HEAD:feat/x")).toEqual([{ doing: "push", branch: "feat/x" }]);
    expect(shell("git push -u origin feat/x")).toEqual([{ doing: "push", branch: "feat/x" }]);
    expect(shell("git push")).toEqual([{ doing: "push" }]);
    expect(shell("git push -u origin HEAD")).toEqual([{ doing: "push" }]);
    expect(shell("git push origin a b")).toEqual([{ doing: "push" }]);
    expect(shell("git push origin --delete feat/x")).toEqual([{ doing: "push" }]);
  });

  it("marks a step whose line runs other commands, whose exit status needn't be its own", () => {
    for (const command of [
      "git push 2>&1 | tail -3",
      "git push; echo ok",
      "git push || true",
      "cd repo && git push",
    ])
      expect(shell(command)).toEqual([{ doing: "push", compound: true }]);
    expect(shell("git push origin a:b; gh pr create --fill")).toEqual([
      { doing: "push", branch: "b", compound: true },
      { doing: "pr.open", compound: true },
    ]);
  });

  it("names Gram's own outward tools and none of its others", () => {
    expect(outwardStarts("mcp__gram__merge_when_ready", { pr: 12 })).toEqual([
      { doing: "gram", name: "merge_when_ready", pr: "12" },
    ]);
    expect(outwardStarts("mcp__gram__pr_resolve_thread", {})).toEqual([
      { doing: "gram", name: "pr_resolve_thread" },
    ]);
    expect(outwardStarts("mcp__gram__pr_status", {})).toEqual([]);
  });
});

describe("appendOutwardLog", () => {
  it("appends one line per call, each read back whole", () => {
    const file = join(mkdtempSync(join(tmpdir(), "gram-outward-log-")), "log", "t.jsonl");
    appendOutwardLog(file, { kind: "opened", agent: "codex", logs: true, at: 1 });
    appendOutwardLog(file, { kind: "started", call: "c", steps: [{ doing: "push" }], at: 2 });
    expect(
      readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line)),
    ).toEqual([
      { kind: "opened", agent: "codex", logs: true, at: 1 },
      { kind: "started", call: "c", steps: [{ doing: "push" }], at: 2 },
    ]);
  });
});
