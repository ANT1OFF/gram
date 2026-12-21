import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import type { AgentModel } from "./models.ts";
import {
  clampEffort,
  claudeFamilyLabel,
  findListed,
  isClaudeFamily,
  RECOMMENDED,
  RECOMMENDED_HISTORY,
  recommendedChanges,
  RecommendationTable,
  resolveSessionModel,
  resolveTier,
  setupOf,
  slotModel,
  tableDiff,
  TIERS,
  tierMissingWhy,
  tierModelName,
  type Tier,
} from "./recommended.ts";
import data from "./recommended/table.json" with { type: "json" };

const efforts = ["low", "medium", "high", "xhigh", "max"] as const;

/** Shaped like Claude Code 2.1.319's `supportedModels()`: aliases with the ids they run. */
const claude: ReadonlyArray<AgentModel> = [
  {
    id: "default",
    displayName: "Default (recommended)",
    supportsEffort: true,
    efforts,
    isDefault: true,
    resolvedId: "claude-opus-5-6[1m]",
  },
  { id: "opus", displayName: "Opus", supportsEffort: true, efforts, resolvedId: "claude-opus-5-6" },
  {
    id: "sonnet",
    displayName: "Sonnet",
    supportsEffort: true,
    efforts,
    resolvedId: "claude-sonnet-5-6",
  },
  { id: "haiku", displayName: "Haiku 5.5", supportsEffort: true, efforts },
  {
    id: "fable",
    displayName: "Fable",
    supportsEffort: true,
    efforts,
    resolvedId: "claude-fable-5-1",
  },
];

const codexRow = (id: string): AgentModel => ({
  id,
  displayName: id,
  supportsEffort: true,
  efforts: ["low", "medium", "high", "xhigh", "max"],
});
/** Codex 0.166.0's listed models (`debug-models-bundled-0.166.json`). */
const codex = ["gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-sol", "gpt-6-luna"].map(
  codexRow,
);

const resolve = (tier: Tier, available: Parameters<typeof resolveTier>[2]) =>
  resolveTier(RECOMMENDED, { tier }, available)?.ref;

describe("the recommendation table", () => {
  it("never recommends an effort above high", () => {
    expect(JSON.stringify(data)).not.toMatch(/"(xhigh|max|ultra)"/);
    const withXhigh = structuredClone(data) as { tiers: { top: { effort: string } } };
    withXhigh.tiers.top.effort = "xhigh";
    expect(() => Schema.decodeUnknownSync(RecommendationTable)(withXhigh)).toThrow();
  });

  it("fills every tier with Claude only, Codex only and both", () => {
    for (const available of [{ claude }, { codex }, { claude, codex }]) {
      for (const tier of TIERS) expect(resolve(tier, available), tier).toBeDefined();
    }
  });

  it("names Claude models by the family alias Claude Code offers", () => {
    const families: Record<Tier, string> = {
      cheap: "haiku",
      scoped: "sonnet",
      lead: "opus",
      top: "fable",
    };
    for (const tier of TIERS) {
      expect(RECOMMENDED.tiers[tier].claude.models).toEqual([families[tier]]);
    }
  });

  it("keeps Gram's own development workflow out of its notes", () => {
    const denied = /merge_when_ready|bun run|AGENTS\.md|worktree|\bGram\b|orchestrat/i;
    for (const tier of TIERS) expect(RECOMMENDED.tiers[tier].note).not.toMatch(denied);
  });
});

describe("resolveTier", () => {
  it("resolves Claude family aliases and pinned-only lists to the newest model, never an older one", () => {
    // Deliberate older pins stay exact even while aliases move on.
    for (const pinnedId of ["claude-opus-5-5", "claude-sonnet-5-5"]) {
      const pinned = { agent: "claude", model: pinnedId, variant: "high" } as const;
      expect(slotModel(pinned, { claude })).toEqual(pinned);
    }

    // Alias rows resolve to the alias itself, carrying the resolved version for labels.
    const lead = resolveTier(RECOMMENDED, { tier: "lead" }, { claude });
    expect(lead?.ref.model).toBe("opus");
    expect(lead?.listed.resolvedId).toBe("claude-opus-5-6");
    expect(tierModelName(lead!)).toBe("Opus 5.6");
    const scoped = resolveTier(RECOMMENDED, { tier: "scoped" }, { claude });
    expect(scoped?.ref.model).toBe("sonnet");
    expect(scoped?.listed.resolvedId).toBe("claude-sonnet-5-6");
    expect(tierModelName(scoped!)).toBe("Sonnet 5.6");

    // When an alias points to an older version while a newer pinned row is listed, the newest wins.
    const olderAliases = [
      { ...codexRow("opus"), resolvedId: "claude-opus-5-5" },
      { ...codexRow("sonnet"), resolvedId: "claude-sonnet-5-5" },
    ];
    const mixed = [
      ...olderAliases,
      { ...codexRow("claude-opus-5-6"), displayName: "Opus 5.6" },
      { ...codexRow("claude-sonnet-5-6"), displayName: "Sonnet 5.6" },
    ];
    expect(resolve("lead", { claude: mixed })?.model).toBe("claude-opus-5-6");
    expect(resolve("scoped", { claude: mixed })?.model).toBe("claude-sonnet-5-6");

    // Pinned-only lists (no alias rows) pick the newest of each family regardless of list order.
    const pinnedOnly = [
      codexRow("claude-opus-4-8"),
      codexRow("claude-opus-5-6"),
      codexRow("claude-opus-5-5"),
      codexRow("claude-opus-5"),
      codexRow("claude-sonnet-5-5"),
      codexRow("claude-sonnet-5-6"),
      codexRow("claude-haiku-4-5-20251001"),
      codexRow("claude-haiku-5-5"),
      codexRow("claude-fable-5-1"),
      codexRow("claude-fable-5-2"),
    ];
    expect(resolve("lead", { claude: pinnedOnly })?.model).toBe("claude-opus-5-6");
    expect(resolve("scoped", { claude: pinnedOnly })?.model).toBe("claude-sonnet-5-6");
    expect(resolve("cheap", { claude: pinnedOnly })?.model).toBe("claude-haiku-5-5");
    expect(resolve("top", { claude: pinnedOnly })?.model).toBe("claude-fable-5-2");
    expect(tierModelName(resolveTier(RECOMMENDED, { tier: "lead" }, { claude: pinnedOnly })!)).toBe(
      "Opus 5.6",
    );

    // Adding a newer model moves the resolved default with no table change.
    const withNextPinned = [
      ...pinnedOnly,
      codexRow("claude-opus-5-7"),
      codexRow("claude-sonnet-6"),
    ];
    const nextLead = resolveTier(RECOMMENDED, { tier: "lead" }, { claude: withNextPinned });
    const nextScoped = resolveTier(RECOMMENDED, { tier: "scoped" }, { claude: withNextPinned });
    expect(nextLead?.ref.model).toBe("claude-opus-5-7");
    expect(tierModelName(nextLead!)).toBe("Opus 5.7");
    expect(nextScoped?.ref.model).toBe("claude-sonnet-6");
    expect(tierModelName(nextScoped!)).toBe("Sonnet 6");

    const movedAlias = claude.map((row) =>
      row.id === "opus" ? { ...row, resolvedId: "claude-opus-5-7" } : row,
    );
    const movedLead = resolveTier(RECOMMENDED, { tier: "lead" }, { claude: movedAlias });
    expect(movedLead?.ref.model).toBe("opus");
    expect(tierModelName(movedLead!)).toBe("Opus 5.7");
  });

  it("prefers the current subscription models while keeping older CLI fallbacks", () => {
    const current = [...codex, codexRow("gpt-6.2-astra"), codexRow("gpt-6.2-sol")];
    for (const tier of ["scoped", "lead"] as const) {
      expect(resolve(tier, { codex: current })?.model).toBe("gpt-6.2-sol");
      expect(resolve(tier, { codex })?.model).toBe("gpt-6.1-sol");
    }
    expect(resolve("top", { codex: [...current, codexRow("gpt-6.3-astra")] })?.model).toBe(
      "gpt-6.3-astra",
    );
    expect(resolve("top", { codex: current })?.model).toBe("gpt-6.2-astra");
    expect(resolve("top", { codex })?.model).toBe("gpt-6-astra");
  });
  it("keeps a slot on its own harness and at its own effort", () => {
    const both = { claude, codex };
    expect(resolveTier(RECOMMENDED, { tier: "scoped", agent: "claude" }, both)?.ref).toEqual({
      agent: "claude",
      model: "sonnet",
      variant: "medium",
      speed: "standard",
    });
    expect(
      resolveTier(RECOMMENDED, { tier: "lead", agent: "codex", variant: "low" }, both)?.ref,
    ).toMatchObject({ agent: "codex", model: "gpt-6.1-sol", variant: "low" });
    expect(resolveTier(RECOMMENDED, { tier: "lead", agent: "codex" }, { claude })).toBeUndefined();
  });

  it("falls back within the tier on an older CLI", () => {
    const older = ["gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"].map(codexRow);
    expect(resolve("scoped", { codex: older })?.model).toBe("gpt-6-sol");
    expect(resolve("cheap", { codex: [codexRow("gpt-5.6-luna")] })?.model).toBe("gpt-5.6-luna");
    expect(resolve("top", { codex: older })).toBeUndefined();
  });

  it("takes the newest Fable the CLI knows", () => {
    const newer = claude.map((row) =>
      row.id === "fable" ? { ...row, resolvedId: "claude-fable-5-2" } : row,
    );
    expect(resolveTier(RECOMMENDED, { tier: "top" }, { claude: newer })?.listed.resolvedId).toBe(
      "claude-fable-5-2",
    );
    const both = [...claude, { ...codexRow("claude-fable-5-2"), displayName: "Fable 5.2" }];
    expect(resolve("top", { claude: both })?.model).toBe("claude-fable-5-2");
  });

  it("resolves against the machine it runs on: no Fable there, no Top", () => {
    const old = claude.filter((row) => row.id !== "fable");
    expect(resolve("top", { claude: old })).toBeUndefined();
    expect(resolve("top", { claude: old, codex })).toMatchObject({ model: "gpt-6-astra" });
  });

  it("ranks dated snapshots and alias labels, while keeping pinned lookups exact", () => {
    const dated = [
      { ...codexRow("claude-haiku-4-5-20251001"), displayName: "Haiku 4.5" },
      { ...codexRow("claude-haiku-5-5-20261001"), displayName: "Haiku" },
      { ...codexRow("claude-haiku-5-5-20261101"), displayName: "Haiku" },
    ];
    expect(resolve("cheap", { claude: dated })?.model).toBe("claude-haiku-5-5-20261101");
    expect(tierModelName(resolveTier(RECOMMENDED, { tier: "cheap" }, { claude: dated })!)).toBe(
      "Haiku 5.5",
    );
    const withUndated = [...dated, { ...codexRow("claude-haiku-5-5"), displayName: "Haiku 5.5" }];
    expect(resolve("cheap", { claude: withUndated })?.model).toBe("claude-haiku-5-5");

    // An alias row without resolvedId still reports its version from displayName.
    const aliasOnly = [{ id: "haiku", displayName: "Haiku 4.5", supportsEffort: false }];
    expect(resolve("cheap", { claude: aliasOnly })?.model).toBe("haiku");
    expect(tierModelName(resolveTier(RECOMMENDED, { tier: "cheap" }, { claude: aliasOnly })!)).toBe(
      "Haiku 4.5",
    );

    // Pinned lookup still requires the exact version requested, never another version.
    expect(findListed("claude", aliasOnly, "claude-haiku-5-5")).toBeUndefined();
    expect(findListed("claude", claude, "claude-opus-5-5")).toBeUndefined();
  });

  it("formats missing-tier messages with capitalized Claude family names", () => {
    const noFable = claude.filter((row) => row.id !== "fable");
    expect(tierMissingWhy(RECOMMENDED, { tier: "top" }, { claude: noFable })).toContain(
      "nothing here fills the Top tier: Claude Code (Fable) isn't listed",
    );
  });

  it("finds nothing on a machine with no harness", () => {
    expect(setupOf({ claude: [], codex: undefined })).toBe("none");
    expect(resolve("lead", {})).toBeUndefined();
  });
});

describe("resolveSessionModel", () => {
  it("keeps the alias when the agent lists it, pins to the newest on pinned-only lists, and refuses when none offered", () => {
    const opus = { agent: "claude", model: "opus", variant: "high" } as const;
    expect(resolveSessionModel(opus, claude)).toMatchObject({ ok: true, model: opus });

    const pinnedOnly = [
      codexRow("claude-opus-5-5"),
      codexRow("claude-opus-5-6"),
      codexRow("claude-sonnet-5-6"),
    ];
    expect(resolveSessionModel(opus, pinnedOnly)).toMatchObject({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-6", variant: "high" },
    });

    expect(resolveSessionModel(opus, [...pinnedOnly, codexRow("claude-opus-5-7")])).toMatchObject({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-7", variant: "high" },
    });

    expect(resolveSessionModel(opus, [codexRow("claude-sonnet-5-6")])).toEqual({
      ok: false,
      family: "opus",
      reason: "missing",
    });

    const olderPin = { agent: "claude", model: "claude-opus-5-5" } as const;
    expect(resolveSessionModel(olderPin, pinnedOnly)).toEqual({ ok: true, model: olderPin });

    const forged = [{ ...codexRow("arbitrary-unapproved-model"), resolvedId: "claude-opus-5-6" }];
    expect(resolveSessionModel(opus, forged)).toMatchObject({ ok: true, model: opus });
  });

  it("enforces exact pinned ids in embedded/hosted mode and handles [1m] family variants", () => {
    const opus = { agent: "claude", model: "opus", variant: "high" } as const;
    expect(resolveSessionModel(opus, claude, { exact: true })).toMatchObject({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-6", variant: "high" },
    });
    expect(resolveSessionModel(opus, undefined, { exact: true })).toEqual({
      ok: false,
      family: "opus",
      reason: "unavailable",
    });
    expect(resolveSessionModel(opus, [], { exact: true })).toEqual({
      ok: false,
      family: "opus",
      reason: "empty",
    });
    expect(
      resolveSessionModel(opus, [{ id: "opus", displayName: "Opus", supportsEffort: true }], {
        exact: true,
      }),
    ).toEqual({ ok: false, family: "opus", reason: "unresolved" });

    expect(isClaudeFamily("opus[1m]")).toBe(true);
    expect(claudeFamilyLabel("opus[1m]")).toBe("Opus");
    const opusLong = { agent: "claude", model: "opus[1m]" } as const;
    const pinnedWithLong = [codexRow("claude-opus-5-6"), codexRow("claude-opus-5-6[1m]")];
    expect(resolveSessionModel(opusLong, pinnedWithLong)).toMatchObject({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-6[1m]" },
    });
    expect(resolveSessionModel(opusLong, [codexRow("claude-opus-5-6")])).toEqual({
      ok: false,
      family: "opus",
      reason: "missing",
    });
    const aliasWithLong: ReadonlyArray<AgentModel> = [
      { id: "opus", displayName: "Opus 5.6", resolvedId: "claude-opus-5-6", supportsEffort: true },
      {
        id: "opus[1m]",
        displayName: "Opus 5.6 (1M context)",
        resolvedId: "claude-opus-5-6[1m]",
        supportsEffort: true,
      },
    ];
    expect(resolveSessionModel(opusLong, aliasWithLong)).toMatchObject({
      ok: true,
      model: opusLong,
    });
    expect(resolveSessionModel(opusLong, aliasWithLong, { exact: true })).toMatchObject({
      ok: true,
      model: { agent: "claude", model: "claude-opus-5-6[1m]" },
    });
  });
});

const listed = (values: AgentModel["efforts"]): AgentModel => ({
  id: "m",
  displayName: "m",
  supportsEffort: true,
  ...(values === undefined ? {} : { efforts: values }),
});

describe("clampEffort", () => {
  it("never goes above high", () => {
    expect(clampEffort(listed(efforts), "max")).toBe("high");
    expect(clampEffort(listed(efforts), "xhigh")).toBe("high");
    expect(clampEffort(listed(["xhigh", "max"]), "high")).toBeUndefined();
  });

  it("steps to a level the model lists", () => {
    expect(clampEffort(listed(["low", "high"]), "medium")).toBe("low");
    expect(clampEffort(listed(["low", "medium"]), "none")).toBe("low");
    expect(clampEffort(listed(undefined), "medium")).toBeUndefined();
    expect(clampEffort({ ...listed(efforts), supportsEffort: false }, "medium")).toBeUndefined();
  });
});

describe("tableDiff", () => {
  it("names what moved, one line each", () => {
    const next = structuredClone(RECOMMENDED) as {
      -readonly [K in keyof RecommendationTable]: RecommendationTable[K];
    };
    next.tiers = {
      ...next.tiers,
      scoped: { ...next.tiers.scoped, codex: { models: ["gpt-6.3-sol", "gpt-6.2-sol"] } },
      top: { ...next.tiers.top, effort: "high" },
    };
    next.both = { ...next.both, scoped: "claude" };
    expect(tableDiff(RECOMMENDED, next)).toEqual([
      "Scoped on Codex: gpt-6.2-sol · medium → gpt-6.3-sol · medium",
      "Scoped with both installed: Codex → Claude",
      "Top on Claude: latest Fable · medium → latest Fable · high",
      "Top on Codex: gpt-6.3-astra · medium → gpt-6.3-astra · high",
    ]);
    expect(tableDiff(RECOMMENDED, RECOMMENDED)).toEqual([]);
  });
});

describe("RECOMMENDED_HISTORY", () => {
  it("ends with the table this Gram ships, so a changed table bumps its version and is kept", () => {
    expect(RECOMMENDED_HISTORY.at(-1)).toEqual(RECOMMENDED);
    expect(RECOMMENDED).toEqual(data);
    const versions = RECOMMENDED_HISTORY.map((table) => table.version);
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual(versions.toSorted());
  });
});

describe("recommendedChanges", () => {
  const next = {
    ...RECOMMENDED,
    version: "2027.01",
    tiers: {
      ...RECOMMENDED.tiers,
      scoped: {
        ...RECOMMENDED.tiers.scoped,
        codex: { models: ["gpt-6.3-sol", "gpt-6.2-sol"] as const },
      },
    },
  } as RecommendationTable;
  const history = [RECOMMENDED, next];

  it("lists what changed since the table the user saw", () => {
    expect(recommendedChanges(RECOMMENDED.version, next, history)).toEqual([
      "Scoped on Codex: gpt-6.2-sol · medium → gpt-6.3-sol · medium",
    ]);
    expect(recommendedChanges("2026.12.21")).toEqual([
      "Cheap on Claude: Haiku 5.5 · medium → latest Haiku · medium",
      "Scoped on Claude: Sonnet 5.6 · medium → latest Sonnet · medium",
      "Lead on Claude: Opus 5.6 · medium → latest Opus · medium",
      "Top on Claude: Fable 5.2 · medium → latest Fable · medium",
    ]);
    expect(recommendedChanges("2026.12.12")).toEqual([
      "Cheap on Claude: Haiku 5.5 · medium → latest Haiku · medium",
      "Scoped on Claude: Sonnet 5.5 · medium → latest Sonnet · medium",
      "Lead on Claude: Opus 5.5 · medium → latest Opus · medium",
      "Top on Claude: Fable 5.2 · medium → latest Fable · medium",
    ]);
  });

  it("says nothing for the current table, an unset one, or one this Gram doesn't have", () => {
    expect(recommendedChanges("2027.01", next, history)).toEqual([]);
    expect(recommendedChanges(undefined, next, history)).toEqual([]);
    expect(recommendedChanges("2099.01", next, history)).toEqual([]);
    // Someone who has seen today's table is not told of another change.
    expect(recommendedChanges(RECOMMENDED.version)).toEqual([]);
  });
});
