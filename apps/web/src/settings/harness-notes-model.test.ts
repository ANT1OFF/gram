import type { ModelRef, ProfileId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { OFFERED_AGENTS } from "@/agents/agent-label";
import { switchTargets } from "@/thread/agent-switch-model";

import { harnessGeneralNote, harnessNotes } from "./harness-notes-model";

const claude: ModelRef = { agent: "claude", model: "opus" };
const codex: ModelRef = { agent: "codex", model: "gpt-5-codex" };
const profiled: ModelRef = { ...codex, profileId: "pr-1" as ProfileId };
const agy: ModelRef = { agent: "antigravity", model: "gemini-4-neon" };

describe("harness notes", () => {
  it("explains a harness only while it is relevant: in the list, or the default model's", () => {
    expect(harnessNotes([claude])).toEqual([]);
    expect(harnessNotes([claude], "claude")).toEqual([]);
    expect(harnessNotes([codex, profiled]).map((note) => note.agent)).toEqual(["codex"]);
    const both = harnessNotes(
      [{ agent: "unknown-agent", model: "m" } as unknown as ModelRef, claude],
      "codex",
    );
    expect(both.map((note) => note.agent)).toEqual(["codex"]);
    expect(harnessNotes([codex], "codex")).toHaveLength(1);
  });

  it("explains Antigravity only where the app admits it to a role", () => {
    // On the desktop it takes no role, so a default on it says nothing of roles.
    expect(harnessNotes([claude], "antigravity")).toEqual([]);
    const admitted = ["claude", "codex", "antigravity"] as const;
    expect(harnessNotes([agy, codex], undefined, admitted).map((note) => note.agent)).toEqual([
      "antigravity",
      "codex",
    ]);
  });
});

describe("GitHub Copilot before its harness ships", () => {
  it("is offered nowhere a person picks an agent, nor named among the plain threads", () => {
    expect(OFFERED_AGENTS).not.toContain("copilot");
    expect(harnessGeneralNote()).not.toMatch(/copilot/i);
    const thread = { model: claude } as Parameters<typeof switchTargets>[0];
    expect(switchTargets(thread, [])).not.toContain("copilot");
  });
});
