import type { AgentModel } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { modelOptions } from "./models";
import { shownModels } from "./shown-models";
import { switchChoices } from "./switch-choices";

/** As the Antigravity adapter lists what `agy` reports: Gemini, its presets and its Claude. */
const ANTIGRAVITY: AgentModel[] = [
  {
    id: "gemini-4-neon",
    displayName: "Gemini Neon",
    supportsEffort: true,
    efforts: ["low", "medium", "high", "xhigh"],
    isDefault: true,
  },
  { id: "gemini-pro-orchestrator-neon", displayName: "Orchestrator (Neon)", supportsEffort: false },
  { id: "claude-opus-5-5", displayName: "Claude Opus 5.5", supportsEffort: true, efforts: ["low"] },
  {
    id: "gemini-4-carbon",
    displayName: "Gemini Carbon",
    supportsEffort: true,
    efforts: ["low", "medium", "high"],
  },
  {
    id: "gemini-helium",
    displayName: "Gemini Helium",
    supportsEffort: true,
    efforts: ["low", "medium", "high", "xhigh"],
  },
  { id: "gemini-pro-orchestrator", displayName: "Orchestrator (Carbon)", supportsEffort: false },
  { id: "claude-sonnet-5-5", displayName: "Claude Sonnet 5.5", supportsEffort: false },
];

const ids = (models: readonly AgentModel[] | undefined) => models?.map((model) => model.id);

describe("Antigravity's models as the pickers list them", () => {
  it("keeps every model under its own id: Gemini first, then its Claude, then its agent teams", () => {
    expect(ids(shownModels("antigravity", ANTIGRAVITY))).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-helium",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
    ]);
  });

  it("keeps each model's efforts and default as listed", () => {
    const shown = shownModels("antigravity", ANTIGRAVITY)!;
    for (const model of ANTIGRAVITY) {
      const row = shown.find((each) => each.id === model.id)!;
      expect(row.efforts).toEqual(model.efforts);
      expect(row.supportsEffort).toBe(model.supportsEffort);
      expect(row.isDefault).toBe(model.isDefault);
    }
  });

  it("says what its Claude models and presets are, and leaves its Gemini models as they are", () => {
    const shown = shownModels("antigravity", ANTIGRAVITY)!;
    const byId = (id: string) => shown.find((model) => model.id === id)!;
    expect(byId("gemini-4-neon")).toBe(ANTIGRAVITY[0]);
    expect(byId("claude-opus-5-5").description).toBeDefined();
    expect(byId("gemini-pro-orchestrator-neon").description).toBeDefined();
    expect(byId("gemini-pro-orchestrator-neon").displayName).not.toBe("Orchestrator (Neon)");
  });

  it("leaves every other agent's list as it is", () => {
    const codex: AgentModel[] = [
      { id: "claude-like", displayName: "Not Antigravity", supportsEffort: false },
      { id: "x-orchestrator", displayName: "Orchestrator (X)", supportsEffort: false },
    ];
    expect(shownModels("codex", codex)).toBe(codex);
    expect(shownModels("claude", undefined)).toBeUndefined();
  });

  it("shows a thread already on a preset or a Claude model as listed, not as unknown", () => {
    for (const current of ["gemini-helium", "gemini-pro-orchestrator-neon", "claude-opus-5-5"]) {
      const options = modelOptions(
        shownModels("antigravity", ANTIGRAVITY),
        current,
        [],
        "not listed",
        "Antigravity",
      );
      const row = options.filter((option) => option.value === current);
      expect(row).toHaveLength(1);
      expect(row[0]!.description).not.toBe("not listed");
    }
  });

  it("lists the same rows, in the same order, where another thread can start fresh on it", () => {
    const rows = switchChoices({
      offer: { offered: true, to: "antigravity", fresh: "fresh" },
      models: ANTIGRAVITY,
      group: "Antigravity",
      icon: null,
    });
    expect(rows.map((row) => row.value)).toEqual(
      ids(shownModels("antigravity", ANTIGRAVITY))!.map((id) => `continue-in:antigravity:${id}`),
    );
    expect(rows.find((row) => row.value.endsWith(":claude-opus-5-5"))?.description).toBeDefined();
  });
});
