import * as Schema from "effect/Schema";
import { type AgentKind, ModelRef, type ReasoningVariant } from "./domain.ts";
import { claudeLabel } from "./model-catalogue.ts";
import { currentAntigravityModel, type AgentModel } from "./models.ts";
import v2026_11 from "./recommended/history/2026.11.json" with { type: "json" };
import v2026_11_18 from "./recommended/history/2026.11.18.json" with { type: "json" };
import v2026_12_12 from "./recommended/history/2026.12.12.json" with { type: "json" };
import v2026_12_21 from "./recommended/history/2026.12.21.json" with { type: "json" };
import v2026_12_21_1 from "./recommended/history/2026.12.21.1.json" with { type: "json" };

/** A kind of work, from cheapest to most capable. A following slot stores one of these. */
export const Tier = Schema.Literals(["cheap", "scoped", "lead", "top"]);
export type Tier = typeof Tier.Type;
export const TIERS: ReadonlyArray<Tier> = Tier.literals;

/** Never above high: the recommendation's ceiling, in its data and in everything that follows it. */
export const FollowEffort = Schema.Literals(["none", "low", "medium", "high"]);
export type FollowEffort = typeof FollowEffort.Type;
const EFFORT_ORDER: ReadonlyArray<FollowEffort> = FollowEffort.literals;

/** An effort past the recommendation's ceiling: `xhigh` or `max`. */
export const aboveHigh = (effort: ReasoningVariant): boolean => !Schema.is(FollowEffort)(effort);

/**
 * A slot that follows the recommendation: resolved through the table each time it's used, on the
 * machine it runs on. `agent` keeps it on one harness, `variant` at one effort, still following.
 */
/** The harnesses the recommendation table covers; OpenCode runs the models neither of them does. */
export const TierAgent = Schema.Literals(["claude", "codex"]);
export type TierAgent = typeof TierAgent.Type;

/** Whether the recommendation table names `agent`'s models. */
export const isTierAgent = (agent: AgentKind): agent is TierAgent =>
  (TierAgent.literals as ReadonlyArray<string>).includes(agent);

export const TierRef = Schema.Struct({
  tier: Tier,
  agent: Schema.optionalKey(TierAgent),
  variant: Schema.optionalKey(FollowEffort),
});
export type TierRef = typeof TierRef.Type;

const knownTier = (tier: string): tier is Tier => (TIERS as ReadonlyArray<string>).includes(tier);

/**
 * A slot that follows a tier this version of Gram doesn't know, as a newer Gram (or a newer table)
 * stored it. Kept exactly as stored so nothing is lost, and never resolved: it is unavailable here,
 * and whatever stands in for an unavailable slot is used. A known tier never decodes as one, so a
 * known tier above high is still refused.
 */
export const UnknownTierRef = Schema.Struct({
  tier: Schema.String.check(
    Schema.makeFilter(
      (tier: string) => !knownTier(tier) || "Expected a tier this Gram doesn't know.",
    ),
  ),
  agent: Schema.optionalKey(Schema.String),
  variant: Schema.optionalKey(Schema.String),
});
export type UnknownTierRef = typeof UnknownTierRef.Type;

/**
 * A model slot: following a tier, or pinned to the model and effort the user chose; or following
 * a tier from a newer Gram, which this one keeps but can't resolve.
 */
export const ModelSlot = Schema.Union([ModelRef, TierRef, UnknownTierRef]);
export type ModelSlot = typeof ModelSlot.Type;

/** Whether a slot follows a tier this Gram knows, and so resolves through its table. */
export const isTierRef = <T extends object>(slot: T): slot is Extract<T, { readonly tier: Tier }> =>
  "tier" in slot && typeof slot.tier === "string" && knownTier(slot.tier);

/** Whether a slot follows a tier only a newer Gram knows: kept, never resolved. */
export const isUnknownTier = <T extends object>(
  slot: T,
): slot is Extract<T, { readonly tier: string }> =>
  "tier" in slot && typeof slot.tier === "string" && !knownTier(slot.tier);

/** Whether a slot is pinned to the model and effort the user chose, following no tier. */
export const isPinned = <T extends object>(
  slot: T,
): slot is Exclude<T, { readonly tier: string }> => !("tier" in slot);

/** The harness a slot names, if it names one this Gram knows: its own, or the one it keeps to. */
export const slotAgent = (slot: ModelSlot | undefined): AgentKind | undefined =>
  slot === undefined || isUnknownTier(slot) ? undefined : slot.agent;

/** Why a slot on a tier only a newer Gram knows can't run here. */
export const unknownTierWhy = (tier: string): string =>
  `it follows the "${tier}" tier, which only a newer version of Gram knows; update Gram, or pick a model for it`;

const VendorPick = Schema.Struct({
  models: Schema.NonEmptyArray(Schema.NonEmptyString),
  effort: Schema.optionalKey(FollowEffort),
});

const TierPick = Schema.Struct({
  note: Schema.NonEmptyString,
  effort: FollowEffort,
  helpers: Schema.optionalKey(Schema.Record(Schema.String, FollowEffort)),
  claude: VendorPick,
  codex: VendorPick,
});

/** The versioned recommendation Gram ships. Nothing is fetched: a release carries a new one. */
export const RecommendationTable = Schema.Struct({
  version: Schema.NonEmptyString,
  tiers: Schema.Struct({ cheap: TierPick, scoped: TierPick, lead: TierPick, top: TierPick }),
  /** With both harnesses signed in, which one fills each tier first. */
  both: Schema.Struct({ cheap: TierAgent, scoped: TierAgent, lead: TierAgent, top: TierAgent }),
});
export type RecommendationTable = typeof RecommendationTable.Type;

/**
 * Every table a Gram release has shipped, oldest first, the current one last: what a user who saw
 * an older one is told changed since. Changing `table.json` means bumping its `version` and adding
 * the new table here as `recommended/history/<version>.json`, keeping the older ones; a test holds
 * the last entry equal to `table.json`.
 */
export const RECOMMENDED_HISTORY: ReadonlyArray<RecommendationTable> = [
  v2026_11,
  v2026_11_18,
  v2026_12_12,
  v2026_12_21,
  v2026_12_21_1,
].map((table) => Schema.decodeUnknownSync(RecommendationTable)(table));

export const RECOMMENDED: RecommendationTable = RECOMMENDED_HISTORY.at(-1)!;

/**
 * What changed in the recommendation since the table version `seen`, one line each
 * (`tableDiff`): for What's New and the Settings row. Nothing when `seen` is the current table,
 * unset, or a version this Gram doesn't have (a newer Gram's).
 */
export const recommendedChanges = (
  seen: string | undefined,
  table: RecommendationTable = RECOMMENDED,
  history: ReadonlyArray<RecommendationTable> = RECOMMENDED_HISTORY,
): ReadonlyArray<string> => {
  if (seen === undefined || seen === table.version) return [];
  const before = history.find((each) => each.version === seen);
  return before === undefined ? [] : tableDiff(before, table);
};

/** What a machine can run: each harness's listed models, absent or empty when it can't. */
export interface AvailableModels {
  readonly claude?: ReadonlyArray<AgentModel> | undefined;
  readonly codex?: ReadonlyArray<AgentModel> | undefined;
  readonly opencode?: ReadonlyArray<AgentModel> | undefined;
}

export type Setup = "claude" | "codex" | "both" | "none";

const has = (models: ReadonlyArray<AgentModel> | undefined) =>
  models !== undefined && models.length > 0;

/** Derived from what lists models, so installing a second harness later moves tiers by itself. */
export const setupOf = (available: AvailableModels): Setup => {
  const claude = has(available.claude);
  const codex = has(available.codex);
  return claude && codex ? "both" : claude ? "claude" : codex ? "codex" : "none";
};

const other = (agent: TierAgent): TierAgent => (agent === "claude" ? "codex" : "claude");

/** The harnesses a tier tries, in order, for this setup (or only the slot's own harness). */
export const tierAgents = (
  table: RecommendationTable,
  tier: Tier,
  setup: Setup,
  agent?: TierAgent,
): ReadonlyArray<TierAgent> => {
  if (agent !== undefined) return [agent];
  if (setup === "both") return [table.both[tier], other(table.both[tier])];
  return setup === "none" ? [] : [setup];
};

const LONG_WINDOW = /\[1m\]$/i;
const bare = (id: string) => id.replace(LONG_WINDOW, "");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const CLAUDE_FAMILIES = new Set(["opus", "sonnet", "haiku", "fable"]);

/** Whether `id` is a Claude family alias (`opus`, `sonnet`, `haiku`, `fable`, with optional `[1m]`). */
export const isClaudeFamily = (id: string): boolean => CLAUDE_FAMILIES.has(bare(id).toLowerCase());

/** Capitalized label for a Claude family alias (`opus` or `opus[1m]` → "Opus"). */
export const claudeFamilyLabel = (id: string): string => {
  const base = bare(id);
  return `${base[0]!.toUpperCase()}${base.slice(1).toLowerCase()}`;
};

/**
 * Whether `models` looks like a real Claude model catalogue (an alias, `default`, or a `claude-*`
 * id), rather than an empty list or synthetic echo-agent stub.
 */
export const isClaudeCatalogue = (
  models: ReadonlyArray<Pick<AgentModel, "id" | "resolvedId">>,
): boolean =>
  models.some((row) => {
    const id = bare(row.id).toLowerCase();
    const runs = bare(row.resolvedId ?? row.id)
      .toLowerCase()
      .replace(/^(?:a-|anthropic\/)/, "");
    return isClaudeFamily(id) || id === "default" || runs.startsWith("claude-");
  });

const compareVersion = (a: ReadonlyArray<number>, b: ReadonlyArray<number>): number => {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left - right;
  }
  return 0;
};

const parseClaudeId = (
  raw: string,
  family: string,
):
  | { readonly version: ReadonlyArray<number>; readonly undated: boolean; readonly date: number }
  | undefined => {
  const stripped = bare(raw)
    .trim()
    .toLowerCase()
    .replace(/^(?:a-|anthropic\/)/, "");
  const dated = /-(\d{8})$/.exec(stripped);
  const base = dated === null ? stripped : stripped.slice(0, dated.index);
  const match = new RegExp(`^claude-${escape(family)}-(\\d+(?:[.-]\\d+)*)$`).exec(base);
  if (match === null) return undefined;
  return {
    version: match[1]!.split(/[.-]/).map(Number),
    undated: dated === null,
    date: dated === null ? 0 : Number(dated[1]),
  };
};

const parseClaudeName = (
  displayName: string,
  family: string,
): ReadonlyArray<number> | undefined => {
  const match = new RegExp(
    `^(?:claude\\s+)?${escape(family)}\\s+(\\d+(?:\\.\\d+)*)(?:\\s|$)`,
    "i",
  ).exec(displayName.trim());
  return match === null ? undefined : match[1]!.split(".").map(Number);
};

interface ClaudeFamilyCandidate<T> {
  readonly row: T;
  readonly version: ReadonlyArray<number> | undefined;
  readonly undated: boolean;
  readonly date: number;
  readonly isAlias: boolean;
  readonly isDefault: boolean;
  readonly windowed: boolean;
}

const betterClaudeCandidate = <T>(
  a: ClaudeFamilyCandidate<T>,
  b: ClaudeFamilyCandidate<T>,
): boolean => {
  if (a.version !== undefined && b.version !== undefined) {
    const cmp = compareVersion(a.version, b.version);
    if (cmp !== 0) return cmp > 0;
  } else if (a.version !== undefined || b.version !== undefined) {
    if (a.isAlias !== b.isAlias) return a.isAlias;
    return a.version !== undefined;
  }
  if (a.isDefault !== b.isDefault) return !a.isDefault;
  if (a.isAlias !== b.isAlias) return a.isAlias;
  if (a.undated !== b.undated) return a.undated;
  if (a.date !== b.date) return a.date > b.date;
  if (a.windowed !== b.windowed) return !a.windowed;
  return false;
};

const findClaudeFamily = <
  T extends Pick<AgentModel, "id" | "resolvedId"> & { readonly displayName?: string },
>(
  models: ReadonlyArray<T>,
  wanted: string,
): T | undefined => {
  const wantLong = LONG_WINDOW.test(wanted);
  const family = bare(wanted).toLowerCase();
  let best: ClaudeFamilyCandidate<T> | undefined;
  for (const row of models) {
    const windowed =
      LONG_WINDOW.test(row.id) ||
      (row.resolvedId !== undefined && LONG_WINDOW.test(row.resolvedId));
    if (wantLong && !windowed) continue;
    const isDefault = row.id === "default";
    const isAlias = !isDefault && bare(row.id).toLowerCase() === family;
    const fromResolved =
      row.resolvedId === undefined ? undefined : parseClaudeId(row.resolvedId, family);
    const fromId = parseClaudeId(row.id, family);
    const fromName =
      row.displayName === undefined ? undefined : parseClaudeName(row.displayName, family);
    let candidate: ClaudeFamilyCandidate<T> | undefined;
    if (fromResolved !== undefined) {
      candidate = { row, ...fromResolved, isAlias, isDefault, windowed };
    } else if (fromId !== undefined) {
      candidate = { row, ...fromId, isAlias, isDefault, windowed };
    } else if (
      isAlias &&
      (row.resolvedId === undefined || bare(row.resolvedId).toLowerCase() === family)
    ) {
      candidate = { row, version: fromName, undated: true, date: 0, isAlias, isDefault, windowed };
    } else if (!isDefault && row.resolvedId === undefined && fromName !== undefined) {
      candidate = { row, version: fromName, undated: true, date: 0, isAlias, isDefault, windowed };
    }
    if (candidate !== undefined && (best === undefined || betterClaudeCandidate(candidate, best))) {
      best = candidate;
    }
  }
  return best?.row;
};

export type SessionModelRefusalReason = "unavailable" | "empty" | "missing" | "unresolved";

/**
 * The model a fresh session runs for `ref` against `models`: non-Claude agents, gateway profiles,
 * and exact pinned ids pass through unchanged. A Claude family alias (`opus`, `sonnet`, `haiku`,
 * `fable`, and `[1m]` variants) resolves to the newest listed model of that family. When `exact`
 * is true (embedded and hosted sessions), the exact pinned id (`resolvedId` or `id`) is always
 * returned, refusing if `models` is missing, empty, has no model of that family, or lists the
 * alias without an exact id. Otherwise, an alias row stays as the alias and a pinned-only list
 * resolves to its newest pinned id without emitting a forged host alias.
 */
export const resolveSessionModel = <
  T extends Pick<AgentModel, "id" | "resolvedId"> & { readonly displayName?: string },
>(
  ref: ModelRef,
  models: ReadonlyArray<T> | undefined,
  options?: { readonly exact?: boolean },
):
  | { readonly ok: true; readonly model: ModelRef; readonly listed?: T }
  | { readonly ok: false; readonly family: string; readonly reason: SessionModelRefusalReason } => {
  if (ref.agent !== "claude" || ref.profileId !== undefined || !isClaudeFamily(ref.model)) {
    return { ok: true, model: ref };
  }
  const exact = options?.exact === true;
  const wanted = ref.model.toLowerCase();
  const family = bare(wanted);
  if (models === undefined) {
    return exact ? { ok: false, family, reason: "unavailable" } : { ok: true, model: ref };
  }
  if (models.length === 0) return { ok: false, family, reason: "empty" };
  const row = findClaudeFamily(models, wanted);
  if (row === undefined) return { ok: false, family, reason: "missing" };
  const exactId =
    row.resolvedId !== undefined && parseClaudeId(row.resolvedId, family) !== undefined
      ? row.resolvedId
      : parseClaudeId(row.id, family) !== undefined
        ? row.id
        : undefined;
  if (exact) {
    if (exactId === undefined) return { ok: false, family, reason: "unresolved" };
    return {
      ok: true,
      model: exactId === ref.model ? ref : { ...ref, model: exactId },
      listed: row,
    };
  }
  const trustedId =
    row.id.toLowerCase() === wanted || parseClaudeId(row.id, family) !== undefined
      ? row.id
      : row.id === "default" && exactId !== undefined
        ? LONG_WINDOW.test(wanted)
          ? exactId
          : bare(exactId)
        : ref.model;
  return {
    ok: true,
    model: trustedId === ref.model ? ref : { ...ref, model: trustedId },
    listed: row,
  };
};

/**
 * The listed row that runs `id`: for a Claude family name (`opus`, `sonnet`, `haiku`, `fable`, and
 * `[1m]` variants), the newest listed model of that family (alias or pinned); for any pinned or
 * non-Claude id, a row matching that id or an alias's resolved id, dated snapshots included.
 */
export const findListed = (
  agent: AgentKind,
  models: ReadonlyArray<AgentModel>,
  id: string,
): AgentModel | undefined => {
  if (agent === "claude" && id !== "default" && isClaudeFamily(id)) {
    return findClaudeFamily(models, id.toLowerCase());
  }
  const runs = (value: string | undefined) =>
    value !== undefined && new RegExp(`^${escape(id)}(?:-\\d{8})?$`).test(bare(value));
  const label = agent === "claude" ? claudeLabel(id) : undefined;
  const matches = models.filter(
    (row) =>
      runs(row.id) ||
      runs(row.resolvedId) ||
      (label !== undefined &&
        row.resolvedId === undefined &&
        new RegExp(`^${escape(label)}(?:\\s|$)`).test(row.displayName)),
  );
  return matches.find((row) => row.id !== "default") ?? matches[0];
};

/** The effort to run at: what was asked, never above high, and only one the model lists. */
export const clampEffort = (
  model: AgentModel,
  wanted: ReasoningVariant,
): FollowEffort | undefined => {
  if (!model.supportsEffort) return undefined;
  const listed = EFFORT_ORDER.filter((effort) => model.efforts?.includes(effort) ?? false);
  if (listed.length === 0) return undefined;
  const asked = EFFORT_ORDER.findIndex((effort) => effort === wanted);
  const ceiling = asked === -1 ? EFFORT_ORDER.length - 1 : asked;
  const below = listed.filter((effort) => EFFORT_ORDER.indexOf(effort) <= ceiling);
  return below.at(-1) ?? listed[0];
};

export interface ResolvedTier {
  readonly tier: Tier;
  readonly agent: TierAgent;
  /** The listed row it runs on, for its label. */
  readonly listed: AgentModel;
  /** What a thread records: concrete, so a running thread never changes under itself. */
  readonly ref: ModelRef;
}

/** The tier's starting effort on `agent`, before the slot's own and the model's clamp. */
export const tierEffort = (table: RecommendationTable, tier: Tier, agent: TierAgent) =>
  table.tiers[tier][agent].effort ?? table.tiers[tier].effort;

/**
 * Resolve a following slot against what this machine lists: the first candidate, in the setup's
 * harness order, that it offers. Undefined when nothing in the tier is there. Never a gateway.
 */
export const resolveTier = (
  table: RecommendationTable,
  ref: TierRef,
  available: AvailableModels,
): ResolvedTier | undefined => {
  for (const agent of tierAgents(table, ref.tier, setupOf(available), ref.agent)) {
    const models = available[agent] ?? [];
    for (const id of table.tiers[ref.tier][agent].models) {
      const listed = findListed(agent, models, id);
      if (listed === undefined) continue;
      const effort = clampEffort(listed, ref.variant ?? tierEffort(table, ref.tier, agent));
      return {
        tier: ref.tier,
        agent,
        listed,
        ref: {
          agent,
          model: listed.id,
          ...(effort === undefined ? {} : { variant: effort }),
          speed: "standard",
        },
      };
    }
  }
  return undefined;
};

const TIER_NAMES: Record<Tier, string> = {
  cheap: "Cheap",
  scoped: "Scoped",
  lead: "Lead",
  top: "Top",
};
const AGENT_NAMES: Record<TierAgent, string> = { claude: "Claude", codex: "Codex" };

export const tierName = (tier: Tier): string => TIER_NAMES[tier];

const tableModelName = (agent: TierAgent, id: string): string => {
  if (agent !== "claude") return id;
  if (isClaudeFamily(id)) return `latest ${claudeFamilyLabel(id)}`;
  return claudeLabel(id) ?? id;
};

/**
 * What changed between two tables, one line each, for What's New: the first choice and effort of
 * each tier on each harness, and which harness leads a tier when both are installed.
 */
export const tableDiff = (
  before: RecommendationTable,
  after: RecommendationTable,
): ReadonlyArray<string> => {
  const lines: Array<string> = [];
  for (const tier of TIERS) {
    for (const agent of TierAgent.literals) {
      const was = `${tableModelName(agent, before.tiers[tier][agent].models[0])} · ${tierEffort(before, tier, agent)}`;
      const now = `${tableModelName(agent, after.tiers[tier][agent].models[0])} · ${tierEffort(after, tier, agent)}`;
      if (was !== now) lines.push(`${TIER_NAMES[tier]} on ${AGENT_NAMES[agent]}: ${was} → ${now}`);
    }
    if (before.both[tier] !== after.both[tier]) {
      lines.push(
        `${TIER_NAMES[tier]} with both installed: ${AGENT_NAMES[before.both[tier]]} → ${AGENT_NAMES[after.both[tier]]}`,
      );
    }
  }
  return lines;
};

/**
 * What a slot runs on, here: a pinned slot as the user set it, a following one resolved now.
 * Undefined for an unset slot, or a tier nothing on this machine fills.
 */
export const slotModel = (
  slot: ModelSlot | undefined,
  available: AvailableModels,
  table: RecommendationTable = RECOMMENDED,
): ModelRef | undefined => {
  if (slot === undefined) return undefined;
  if (isPinned(slot)) return currentAntigravityModel(slot);
  return isTierRef(slot) ? resolveTier(table, slot, available)?.ref : undefined;
};

const missingModelName = (agent: TierAgent, id: string): string =>
  agent === "claude" && isClaudeFamily(id) ? claudeFamilyLabel(id) : id;

/** Why nothing on this machine fills a tier, ending in its fix. */
export const tierMissingWhy = (
  table: RecommendationTable,
  ref: TierRef,
  available: AvailableModels,
): string => {
  const agents = tierAgents(table, ref.tier, setupOf(available), ref.agent);
  if (agents.length === 0)
    return `nothing here fills the ${tierName(ref.tier)} tier: neither Claude Code nor Codex lists any models; install one and sign in`;
  const named = agents
    .map(
      (agent) =>
        `${agent === "claude" ? "Claude Code" : "Codex"} (${table.tiers[ref.tier][agent].models.map((id) => missingModelName(agent, id)).join(", ")})`,
    )
    .join(" or ");
  return `nothing here fills the ${tierName(ref.tier)} tier: ${named} isn't listed; update it, or pick a model for this slot`;
};

/**
 * A slot as it stands on this machine: the model it runs on, or, for one that follows a tier this
 * machine can't fill (or only a newer Gram knows), why, so its caller can say so beside whatever
 * stands in. Nothing for an unset slot.
 */
export const slotHere = (
  slot: ModelSlot | undefined,
  available: AvailableModels,
  table: RecommendationTable = RECOMMENDED,
): { readonly model?: ModelRef; readonly missing?: string } => {
  if (slot === undefined) return {};
  if (isPinned(slot)) return { model: currentAntigravityModel(slot) };
  if (!isTierRef(slot)) return { missing: unknownTierWhy(slot.tier) };
  const resolved = resolveTier(table, slot, available);
  return resolved === undefined
    ? { missing: tierMissingWhy(table, slot, available) }
    : { model: resolved.ref };
};

/**
 * A slot as its tier's first choice on its harness (or the one the setup with both installed
 * puts first), for a world that runs every model: synthetic previews and fixtures, never a machine.
 */
export const firstChoiceOf = (
  slot: ModelSlot,
  table: RecommendationTable = RECOMMENDED,
): ModelRef => {
  if (isPinned(slot)) return currentAntigravityModel(slot);
  if (!isTierRef(slot)) return firstChoiceOf({ tier: "lead" }, table);
  const agent = slot.agent ?? table.both[slot.tier];
  return {
    agent,
    model: table.tiers[slot.tier][agent].models[0],
    variant: slot.variant ?? tierEffort(table, slot.tier, agent),
  };
};

/**
 * What to try for a worker that stopped with its checks still failing, in the order the
 * orchestrator is taught: first whether they are its to fix at all (a flake, a stale run, a check
 * outside the change), then one effort level up, never past high, then the next tier up at its own
 * effort. The ledger gives it only to a worker at rest with nothing armed: one still at work, or
 * watching its own CI, is fixing them.
 */
export const escalationStep = (model: Pick<ModelRef, "variant">): string => {
  const at = model.variant;
  const lead = "stopped with checks failing: if they are its to fix and it can't";
  if (at === undefined)
    return `${lead} at the model's default effort, raise effort one level (never past high), then the next tier up`;
  const index = EFFORT_ORDER.findIndex((effort) => effort === at);
  const high = EFFORT_ORDER.length - 1;
  if (index === -1 || index >= high) return `${lead} at ${at}, the next tier up`;
  return `${lead} at ${at}, ${EFFORT_ORDER[index + 1]}${index + 1 < high ? ", then high" : ""}, then the next tier up`;
};

/**
 * A resolved tier's model as the recommendation names it: Claude's by family and version from the
 * id it runs ("Opus 5.6"), since an alias row's own name ("Opus") leaves out which; any other by
 * the name its CLI lists ("GPT-6.1-Sol").
 */
export const tierModelName = (resolved: Pick<ResolvedTier, "agent" | "listed">): string => {
  const { listed } = resolved;
  if (resolved.agent === "claude") {
    const named = claudeLabel(
      bare(listed.resolvedId ?? listed.id)
        .replace(/^(?:a-|anthropic\/)/i, "")
        .replace(/-\d{8}$/, ""),
    );
    if (named !== undefined) return named;
    if (listed.displayName !== "" && listed.displayName.toLowerCase() !== listed.id.toLowerCase()) {
      return listed.displayName;
    }
    if (isClaudeFamily(listed.id)) return claudeFamilyLabel(listed.id);
  }
  return listed.displayName === "" ? listed.id : listed.displayName;
};

/**
 * What a joined machine's host reports, as tier resolution may use it: only the table's own Claude
 * candidates the host says it has (by an id or the id an alias runs), each as the table names it,
 * with the efforts the host reports. A host's list can only narrow what may run there; it never
 * supplies a model id of its own, so a forged alias can't put a worker on an unapproved model.
 */
export const hostCandidates = (
  hostModels: ReadonlyArray<Pick<AgentModel, "id" | "resolvedId" | "supportsEffort" | "efforts">>,
  table: RecommendationTable = RECOMMENDED,
): ReadonlyArray<AgentModel> => {
  const ids = [...new Set(TIERS.flatMap((tier) => table.tiers[tier].claude.models))];
  return ids.flatMap((id) => {
    const row = hostListing(hostModels, id);
    return row === undefined
      ? []
      : [
          {
            id,
            displayName: id,
            supportsEffort: row.supportsEffort,
            ...(row.efforts === undefined ? {} : { efforts: row.efforts }),
          },
        ];
  });
};

const plainId = (id: string) => bare(id).replace(/-\d{8}$/, "");

/**
 * The row of a host's list for `model`: for a Claude family name (`opus`, `sonnet`, `haiku`,
 * `fable`), the newest listed model of that family (alias or pinned); otherwise by its id or the id
 * an alias row runs, each side compared without a `[1m]` window or a date suffix, so a dated or
 * windowed id matches its plain model.
 */
export const hostListing = <T extends Pick<AgentModel, "id" | "resolvedId">>(
  hostModels: ReadonlyArray<T>,
  model: string,
): T | undefined => {
  if (isClaudeFamily(model)) {
    return (
      findClaudeFamily(hostModels, model.toLowerCase()) ??
      (LONG_WINDOW.test(model)
        ? findClaudeFamily(hostModels, bare(model).toLowerCase())
        : undefined)
    );
  }
  const wanted = plainId(model);
  return hostModels.find(
    (row) =>
      plainId(row.id) === wanted ||
      (row.resolvedId !== undefined && plainId(row.resolvedId) === wanted),
  );
};
