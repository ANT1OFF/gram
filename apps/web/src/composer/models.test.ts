// @vitest-environment happy-dom
import {
  CUSTOM_MODEL_DESCRIPTION,
  currentAntigravityModel,
  ProfileId,
  withCustomModels,
  type AgentModel,
} from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { effortSection, modelSection } from "./choice-sections";
import { useModelFavourites } from "./model-favourites";
import {
  accountModelWarning,
  allowedModels,
  defaultModelId,
  effortAfterSwitch,
  effortOptions,
  effortsUnlisted,
  gatewayModelWarning,
  LEGACY_GROUP,
  legacyCount,
  matchesModel,
  modelDisplayName,
  modelGroups,
  modelOptions,
  modelRuns,
  NOT_LISTED_BY_ACCOUNT,
  offeredModels,
  offeredReplacement,
  NOT_LISTED_BY_CODEX,
  NOT_LISTED_BY_GATEWAY,
  pickerModelId,
  resolveEmbeddedModel,
  servedRows,
  unlistedWarning,
} from "./models";

const models: AgentModel[] = [
  { id: "sonnet", displayName: "Sonnet", supportsEffort: true, efforts: ["low", "high"] },
  { id: "opus", displayName: "Opus", supportsEffort: true, isDefault: true },
  { id: "haiku", displayName: "Haiku", supportsEffort: false },
];

it("shows an existing Argon thread as Carbon with its listed efforts and no extra row", () => {
  const rows: AgentModel[] = [
    {
      id: "gemini-4-carbon",
      displayName: "Gemini Carbon",
      supportsEffort: true,
      efforts: ["low", "medium", "high"],
    },
  ];
  const saved = { agent: "antigravity", model: "gemini-4-argon", variant: "medium" } as const;
  const model = currentAntigravityModel(saved);
  const picked = pickerModelId(rows, model.model);
  const options = modelOptions(rows, picked);
  expect(modelDisplayName(rows, saved.agent, saved.model)).toBe("Gemini Carbon");
  expect(modelSection({ value: picked, options, onChange: () => {} })).toMatchObject({
    value: "gemini-4-carbon",
    named: "Gemini Carbon",
  });
  expect(options.map((o) => o.value)).toEqual(["gemini-4-carbon"]);
  expect(effortOptions(rows, picked).map((o) => o.value)).toEqual(["low", "medium", "high"]);
  expect(model.variant).toBe("medium");
});

describe("allowedModels", () => {
  it("lists only what a thread's profile lets it run, by the model each alias runs", () => {
    const rows: AgentModel[] = [
      { id: "sonnet", displayName: "Sonnet 5.5", supportsEffort: true },
      { id: "haiku", displayName: "Haiku 5.5", supportsEffort: false },
      { id: "claude-opus-5-5", displayName: "Opus 5.5", supportsEffort: true },
    ];
    expect(allowedModels(rows, "claude", undefined)).toBe(rows);
    expect(allowedModels(rows, "claude", {})).toBe(rows);
    expect(
      allowedModels(rows, "claude", { models: ["claude-haiku-5-5"] })?.map((m) => m.id),
    ).toEqual(["haiku"]);
    expect(allowedModels(rows, "codex", { models: ["claude-haiku-5-5"] })).toEqual([]);
  });
});

describe("modelOptions", () => {
  it("uses the server's models and keeps an unknown current model selectable", () => {
    expect(modelOptions(models, "claude-unlisted").map((o) => o.value)).toEqual([
      "sonnet",
      "opus",
      "haiku",
      "claude-unlisted",
    ]);
  });

  it("falls back to the built-in list while models.list is unavailable", () => {
    expect(modelOptions(undefined, "opus").map((o) => o.value)).toEqual([
      "opus",
      "sonnet",
      "haiku",
    ]);
  });
});

describe("gateway model warnings", () => {
  const gateway: AgentModel[] = [
    { id: "gpt-6.1-sol", displayName: "gpt-6.1-sol", supportsEffort: false },
    {
      id: "a-claude-opus-5.5",
      displayName: "a-claude-opus-5.5",
      description: "Opus",
      supportsEffort: false,
      warning: "Codex doesn't know this model; it runs on generic settings",
    },
  ];

  it("describes an agent's unknown model by its warning, and an unlisted current model", () => {
    const options = modelOptions(gateway, "gpt-4.1", [], NOT_LISTED_BY_GATEWAY);
    expect(options.map((o) => [o.value, o.description])).toEqual([
      ["gpt-6.1-sol", undefined],
      ["a-claude-opus-5.5", "Codex doesn't know this model; it runs on generic settings"],
      ["gpt-4.1", NOT_LISTED_BY_GATEWAY],
    ]);
  });

  it("tints the picker for the thread's own model only once the models are in", () => {
    expect(gatewayModelWarning(gateway, "gpt-6.1-sol")).toBeUndefined();
    expect(gatewayModelWarning(gateway, "a-claude-opus-5.5")).toContain("doesn't know");
    expect(gatewayModelWarning(gateway, "gpt-4.1")).toBe(NOT_LISTED_BY_GATEWAY);
    expect(gatewayModelWarning(undefined, "gpt-4.1")).toBeUndefined();
  });
});

describe("Claude account model warnings", () => {
  const account: AgentModel[] = [
    { id: "default", displayName: "Default", supportsEffort: false, resolvedId: "claude-opus-5-5" },
    { id: "opus", displayName: "Opus", supportsEffort: false, resolvedId: "claude-opus-5-5" },
    {
      id: "claude-fable-5-1[1m]",
      displayName: "Fable",
      supportsEffort: false,
      resolvedId: "claude-fable-5-1",
    },
  ];

  it("counts a model an alias row runs, or its long-context variant, as offered", () => {
    for (const id of ["opus", "claude-opus-5-5", "opus[1m]", "claude-fable-5-1", "default"]) {
      expect(accountModelWarning(account, id)).toBeUndefined();
    }
    expect(accountModelWarning(account, "claude-mythos-5-1")).toBe(NOT_LISTED_BY_ACCOUNT);
    expect(accountModelWarning(undefined, "claude-mythos-5-1")).toBeUndefined();
  });

  it("keeps a thread's model the account dropped selectable, and says so", () => {
    const options = modelOptions(account, "claude-mythos-5-1", undefined, NOT_LISTED_BY_ACCOUNT);
    expect(options.at(-1)).toEqual({
      value: "claude-mythos-5-1",
      label: "Mythos 5.1",
      description: NOT_LISTED_BY_ACCOUNT,
    });
    // The id an alias runs is that alias's row, not a row of its own.
    expect(
      modelOptions(account, "claude-opus-5-5", undefined, NOT_LISTED_BY_ACCOUNT).map(
        (o) => o.value,
      ),
    ).toEqual(["default", "opus", "claude-fable-5-1[1m]"]);
    expect(pickerModelId(account, "claude-opus-5-5")).toBe("opus");
  });

  it("never offers Mythos from the built-in fallback, and keeps gateway wording apart", () => {
    expect(modelOptions(undefined, undefined).map((o) => o.value)).toEqual([
      "opus",
      "sonnet",
      "haiku",
    ]);
    expect(unlistedWarning("claude", undefined)).toBe(NOT_LISTED_BY_ACCOUNT);
    expect(unlistedWarning("claude", ProfileId.make("litellm"))).toBe(NOT_LISTED_BY_GATEWAY);
    expect(unlistedWarning("codex", undefined)).toBe(NOT_LISTED_BY_CODEX);
    // A gateway's rows name no resolved id, so only the exact id is offered.
    expect(
      gatewayModelWarning([{ id: "x", displayName: "X", supportsEffort: false }], "x[1m]"),
    ).toBe(NOT_LISTED_BY_GATEWAY);
  });
});

describe("effortOptions", () => {
  it("gates on supportsEffort and the listed efforts", () => {
    expect(effortOptions(models, "sonnet").map((o) => o.value)).toEqual(["low", "high"]);
    expect(effortOptions(models, "opus")).toHaveLength(6);
    expect(effortOptions(models, "haiku")).toEqual([]);
  });

  it("offers every effort while the server hasn't listed models", () => {
    expect(effortOptions(undefined, "opus").map((o) => o.label)).toEqual([
      "No thinking",
      "Low effort",
      "Medium effort",
      "High effort",
      "Extra high effort",
      "Max effort",
    ]);
  });

  it("labels as not listed the efforts offered for a model its gateway lists none for", () => {
    const sol: AgentModel = {
      id: "gpt-6.1-sol",
      displayName: "gpt-6.1-sol",
      supportsEffort: true,
      efforts: ["low", "medium", "high", "xhigh"],
      effortsUnlisted: true,
    };
    const offered = effortOptions([...models, sol], "gpt-6.1-sol");
    expect(offered.map((o) => o.value)).toEqual(["low", "medium", "high", "xhigh"]);
    expect(offered[2]?.label).toBe("High effort (not listed)");
    expect(effortsUnlisted([...models, sol], "gpt-6.1-sol")).toBe(true);
    expect(effortsUnlisted([...models, sol], "sonnet")).toBe(false);
  });
});

describe("effortAfterSwitch", () => {
  it("keeps the effort only when the new model offers it", () => {
    expect(effortAfterSwitch(models, "opus", "max")).toBe("max");
    // Sonnet lists low and high, so Max would be an effort it may reject.
    expect(effortAfterSwitch(models, "sonnet", "max")).toBeUndefined();
    expect(effortAfterSwitch(models, "sonnet", "high")).toBe("high");
    expect(effortAfterSwitch(models, "haiku", "high")).toBeUndefined();
    expect(effortAfterSwitch(models, "opus", undefined)).toBeUndefined();
  });
});

describe("defaultModelId", () => {
  it("prefers the model marked default", () => {
    expect(defaultModelId(models)).toBe("opus");
    expect(defaultModelId(undefined)).toBeUndefined();
  });
});

describe("modelGroups", () => {
  const options = modelOptions(models, undefined);

  it("is one section without favourites", () => {
    expect(modelGroups(options, () => false)).toEqual([{ label: "Models", items: options }]);
  });

  it("puts favourites first, each section in the list's order", () => {
    const groups = modelGroups(options, (value) => value === "haiku" || value === "sonnet");
    expect(groups.map((g) => [g.label, g.items.map((o) => o.value)])).toEqual([
      ["Favourites", ["sonnet", "haiku"]],
      ["Other models", ["opus"]],
    ]);
  });

  it("has no empty second section when every model is a favourite", () => {
    expect(modelGroups(options, () => true).map((g) => g.label)).toEqual(["Favourites"]);
  });

  it("sections the rest by agent, then models added in Settings, favourites above them", () => {
    const listed = withCustomModels(models, [{ agent: "claude", id: "claude-eap" }]);
    expect(listed.at(-1)?.description).toBe(CUSTOM_MODEL_DESCRIPTION);
    const claude = modelOptions(listed, "claude-unlisted", undefined, undefined, "Claude Code");
    const codex = modelOptions(
      [{ id: "gpt", displayName: "GPT", supportsEffort: false }],
      undefined,
      [],
      undefined,
      "Codex",
    );
    const groups = modelGroups([...claude, ...codex], (value) => value === "opus");
    expect(groups.map((g) => [g.label, g.items.map((o) => o.value)])).toEqual([
      ["Favourites", ["opus"]],
      // The current model the account doesn't list stays under its agent, not after Custom.
      ["Claude Code", ["sonnet", "haiku", "claude-unlisted"]],
      ["Custom", ["claude-eap"]],
      ["Codex", ["gpt"]],
    ]);
  });
});

describe("matchesModel", () => {
  const option = { value: "claude-sonnet-5-5[1m]", label: "Sonnet 5.5", description: "1M context" };

  it("finds every word in the name, id or description, ignoring case", () => {
    expect(matchesModel(option, "sonnet 1m")).toBe(true);
    expect(matchesModel(option, "CLAUDE context")).toBe(true);
    expect(matchesModel(option, "sonnet opus")).toBe(false);
  });

  it("finds a model by its agent or gateway", () => {
    expect(matchesModel({ ...option, group: "Team Gateway" }, "gateway sonnet")).toBe(true);
    expect(matchesModel({ ...option, group: "Codex" }, "team gateway")).toBe(false);
  });

  it("matches everything for an empty query", () => {
    expect(matchesModel(option, "")).toBe(true);
  });
});

describe("model favourites", () => {
  it("stars and unstars a model per agent", () => {
    const { toggle } = useModelFavourites.getState();
    toggle("claude", "opus");
    toggle("codex", "opus");
    expect(useModelFavourites.getState().keys).toEqual(["claude:opus", "codex:opus"]);
    toggle("claude", "opus");
    expect(useModelFavourites.getState().keys).toEqual(["codex:opus"]);
  });
});

describe("modelDisplayName", () => {
  it("names a model as the composer's picker does, not by its id", () => {
    const listed: AgentModel[] = [
      { id: "synthetic-large", displayName: "Synthetic Large", supportsEffort: false },
    ];
    expect(modelDisplayName(listed, "claude", "synthetic-large")).toBe("Synthetic Large");
    // Before the agent lists its models, Claude's built-in names stand in.
    expect(modelDisplayName(undefined, "claude", "opus")).toBe("Claude Opus");
    // An id nothing names stays as it is.
    expect(modelDisplayName(listed, "codex", "synthetic-codex")).toBe("synthetic-codex");
  });
});

/** A row of a Claude Code or Codex catalogue, named as the CLI names it. */
const catalogueRow = (id: string, displayName: string, resolvedId?: string): AgentModel => ({
  id,
  displayName,
  supportsEffort: true,
  ...(resolvedId === undefined ? {} : { resolvedId }),
});

describe("modelRuns", () => {
  const row = catalogueRow;

  it("is the pinned id a row runs, as the model catalogue reads it", () => {
    expect(modelRuns("claude", row("opus", "Opus", "claude-opus-5-5"))).toBe("claude-opus-5-5");
    expect(modelRuns("claude", row("sonnet", "Sonnet 5.5 · Best for everyday tasks"))).toBe(
      "claude-sonnet-5-5",
    );
    expect(modelRuns("claude", row("sonnet[1m]", "Sonnet 5.5 (1M context)"))).toBe(
      "claude-sonnet-5-5[1m]",
    );
    expect(modelRuns("claude", row("claude-haiku-5-5", "Haiku"))).toBe("claude-haiku-5-5");
    expect(modelRuns("codex", row("gpt-5.5", "GPT-5.5"))).toBe("gpt-5.5");
  });

  it("is unknown for a row that names no model, such as the CLI's default", () => {
    expect(modelRuns("claude", row("default", "Default (recommended)"))).toBeUndefined();
  });
});

describe("offeredModels", () => {
  it("asks the app with the id, what it runs and the gateway", () => {
    const asked: unknown[] = [];
    offeredModels(
      [{ id: "opus", displayName: "Opus 5.5", supportsEffort: true }],
      "claude",
      (model) => {
        asked.push(model);
        return true;
      },
      ProfileId.make("p-1"),
    );
    expect(asked).toEqual([
      { agent: "claude", id: "opus", runs: "claude-opus-5-5", profile: "p-1" },
    ]);
  });
  it("names who pays for each offered row, and leaves a row it can't place as it was", () => {
    const rows = offeredModels(
      [
        { id: "opus", displayName: "Opus 5.5", supportsEffort: true, description: "Most capable" },
        { id: "sonnet", displayName: "Sonnet 5.5", supportsEffort: true },
        { id: "haiku", displayName: "Haiku 5.5", supportsEffort: true },
      ],
      "claude",
      (model) => model.id !== "haiku",
      undefined,
      (model) => {
        if (model.id === "sonnet") throw new Error("unknown");
        return "Your Claude plan";
      },
    );
    expect(rows?.map((row) => [row.id, row.description])).toEqual([
      ["opus", "Most capable · Your Claude plan"],
      ["sonnet", undefined],
    ]);
  });
});

describe("offeredReplacement", () => {
  const listed: AgentModel[] = [
    { id: "haiku", displayName: "Haiku", supportsEffort: false },
    { id: "sonnet", displayName: "Sonnet", supportsEffort: true, isDefault: true },
  ];
  it("moves a draft to the offered default, and leaves it while there is nothing to move to", () => {
    expect(offeredReplacement(listed, true, "opus")).toBe("sonnet");
    expect(offeredReplacement(listed, true, "haiku")).toBeUndefined();
    expect(offeredReplacement(listed, false, "opus")).toBeUndefined();
    expect(offeredReplacement([], true, "opus")).toBeUndefined();
    expect(offeredReplacement(undefined, true, "opus")).toBeUndefined();
  });
});

describe("a thread stored on a raw model id", () => {
  // Synthetic Claude Code rows: `fable` reports no resolved id, so its name says what it runs.
  const claude: AgentModel[] = [
    {
      id: "default",
      displayName: "Default (recommended)",
      supportsEffort: true,
      efforts: ["low", "medium", "high"],
      resolvedId: "claude-opus-5-5",
      isDefault: true,
    },
    {
      id: "opus",
      displayName: "Opus 5.5",
      supportsEffort: true,
      efforts: ["low", "medium", "high"],
      resolvedId: "claude-opus-5-5",
    },
    {
      id: "fable",
      displayName: "Fable 5.2",
      description: "For your toughest challenges",
      supportsEffort: true,
      efforts: ["low", "medium", "high", "xhigh"],
    },
  ];
  /** The model and effort sections as the composer builds them for a thread on `stored`. */
  const sectionsFor = (stored: string) => {
    const picked = pickerModelId(claude, stored);
    const options = modelOptions(claude, picked, undefined, NOT_LISTED_BY_ACCOUNT, "Claude Code");
    return {
      options,
      model: modelSection({ value: picked, options, onChange: () => {} }),
      effort: effortSection({
        efforts: effortOptions(claude, picked),
        value: undefined,
        onChange: () => {},
      }),
    };
  };

  it("shows its catalogue entry, checked, with that entry's efforts", () => {
    const { options, model, effort } = sectionsFor("claude-fable-5-2");
    expect(model.value).toBe("fable");
    expect(model.named).toBe("Fable 5.2");
    // No second row for the raw id: the catalogue's entry stands for it.
    expect(options.map((o) => o.value)).toEqual(["default", "opus", "fable"]);
    expect(effort.unavailable).toBeUndefined();
    expect(effort.options?.map((o) => o.value)).toEqual([
      "default",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(modelDisplayName(claude, "claude", "claude-fable-5-2")).toBe("Fable 5.2");
    expect(accountModelWarning(claude, "claude-fable-5-2")).toBeUndefined();
  });

  it("shows an alias's pinned id as the alias, not the CLI's floating default", () => {
    expect(sectionsFor("claude-opus-5-5").model.named).toBe("Opus 5.5");
  });

  it("keeps an id the catalogue doesn't run as its own row, as before", () => {
    const { options, model, effort } = sectionsFor("claude-fable-5-1");
    expect(model.value).toBe("claude-fable-5-1");
    expect(options.at(-1)).toMatchObject({
      value: "claude-fable-5-1",
      description: NOT_LISTED_BY_ACCOUNT,
    });
    expect(effort.unavailable).toBeDefined();
  });
});

describe("models the embedding app serves", () => {
  const served = servedRows([
    { id: "claude-sonnet-5-5" },
    { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
  ]);

  it("names each by the app's name, else as Claude Code names it, the first the default", () => {
    expect(served?.map((row) => [row.id, row.displayName, row.isDefault === true])).toEqual([
      ["claude-sonnet-5-5", "Sonnet 5.5", true],
      ["claude-opus-5-5", "Claude Opus 5.5", false],
    ]);
    expect(servedRows([])).toBeUndefined();
    expect(servedRows(undefined)).toBeUndefined();
  });

  it("lists a thread on a served id once, checked, with every effort", () => {
    const picked = pickerModelId(served, "claude-sonnet-5-5");
    const options = modelOptions(served, picked, undefined, NOT_LISTED_BY_ACCOUNT, "Claude Code");
    expect(options.map((o) => o.label)).toEqual(["Sonnet 5.5", "Claude Opus 5.5"]);
    expect(modelSection({ value: picked, options, onChange: () => {} }).named).toBe("Sonnet 5.5");
    expect(effortOptions(served, picked).length).toBeGreaterThan(0);
    expect(accountModelWarning(served, "claude-sonnet-5-5")).toBeUndefined();
  });

  it("resolves a saved Claude family alias to the newest offered pinned id without rewriting it", () => {
    const listed = [
      { id: "claude-opus-5-5" },
      { id: "claude-opus-5-6" },
      { id: "claude-sonnet-5-6" },
    ];
    const rows = servedRows(listed)!;
    expect(pickerModelId(rows, "opus")).toBe("claude-opus-5-6");
    expect(modelDisplayName(rows, "claude", "opus")).toBe("Opus 5.6");
    expect(offeredReplacement(rows, true, "opus")).toBeUndefined();
    expect(effortOptions(rows, "opus").length).toBeGreaterThan(0);

    const opus = { agent: "claude", model: "opus", variant: "high" } as const;
    expect(resolveEmbeddedModel(opus, rows, { listed: { claude: listed } })).toEqual({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-6", variant: "high" },
    });
    expect(
      resolveEmbeddedModel(opus, rows, {
        listed: { claude: listed },
        offered: (model) => model.runs !== "claude-opus-5-6",
      }),
    ).toEqual({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-5", variant: "high" },
    });

    const upgraded = [...listed, { id: "claude-opus-5-7" }];
    expect(
      resolveEmbeddedModel(opus, servedRows(upgraded), { listed: { claude: upgraded } }),
    ).toEqual({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-7", variant: "high" },
    });

    const refused = resolveEmbeddedModel(opus, rows, {
      listed: { claude: listed },
      offered: (model) => model.runs === "claude-sonnet-5-6",
    });
    expect(refused).toEqual({ ok: false, message: expect.stringContaining("opus") });

    const exact = { agent: "claude", model: "claude-opus-5-5" } as const;
    expect(resolveEmbeddedModel(exact, rows, { listed: { claude: listed } })).toEqual({
      ok: true,
      model: exact,
    });

    const aliasRows = [
      { id: "opus", displayName: "Opus 5.6", resolvedId: "claude-opus-5-6", supportsEffort: true },
    ];
    expect(resolveEmbeddedModel(opus, aliasRows, {})).toEqual({ ok: true, model: opus });
    expect(
      resolveEmbeddedModel(opus, aliasRows, {
        offered: (model) => model.runs === "claude-opus-5-6",
      }),
    ).toEqual({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-6", variant: "high" },
    });
  });
});

describe("a pinned Claude id no list names", () => {
  it("reads as Claude Code names it, not as the raw id", () => {
    const options = modelOptions(undefined, "claude-sonnet-5-5");
    expect(options.at(-1)).toMatchObject({ value: "claude-sonnet-5-5", label: "Sonnet 5.5" });
    expect(modelDisplayName(undefined, "claude", "claude-sonnet-5-5")).toBe("Sonnet 5.5");
    expect(modelDisplayName(undefined, "codex", "claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
  });
});

describe("legacy models", () => {
  const rows: AgentModel[] = [
    { id: "fable", displayName: "Fable 5.2", supportsEffort: false },
    { id: "claude-fable-5-1", displayName: "Fable 5.1", supportsEffort: false },
  ];

  it("marks a superseded model legacy, unless the thread is on it", () => {
    expect(modelOptions(rows, "fable").map((o) => o.legacy)).toEqual([undefined, true]);
    expect(modelOptions(rows, "claude-fable-5-1").map((o) => o.legacy)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("folds legacy models last, or leaves them out, and never a favourite", () => {
    const options = modelOptions(rows, "fable");
    expect(modelGroups(options, () => false, false)).toEqual([
      { label: "Models", items: [options[0]] },
    ]);
    expect(modelGroups(options, () => false).map((g) => g.label)).toEqual(["Models", LEGACY_GROUP]);
    expect(legacyCount(options, () => false)).toBe(1);
    expect(legacyCount(options, (id) => id === "claude-fable-5-1")).toBe(0);
  });
});
