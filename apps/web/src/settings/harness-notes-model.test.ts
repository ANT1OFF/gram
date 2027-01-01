import type { ModelRef, ProfileId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { harnessNotes } from "./harness-notes-model";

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
    expect(harnessNotes([claude], "antigravity", ["claude", "codex"])).toEqual([]);
    expect(harnessNotes([claude], "antigravity").map((note) => note.agent)).toEqual([
      "antigravity",
    ]);
    const admitted = ["claude", "codex", "antigravity"] as const;
    expect(harnessNotes([agy, codex], undefined, admitted).map((note) => note.agent)).toEqual([
      "antigravity",
      "codex",
    ]);
  });
});
