import * as Schema from "effect/Schema";
import { AgentKind, ReasoningVariant, SpeedMode, type ModelRef } from "./domain.ts";

/** These orchestrators need an explicit selection, pushes and merges set to Allow and no host decision hook. */
export const FULL_ONLY_ORCHESTRATORS = ["antigravity", "grok"] as const;
export const fullOnlyOrchestrator = (agent: AgentKind | undefined): boolean =>
  FULL_ONLY_ORCHESTRATORS.some((kind) => kind === agent);

/** Resolve retired Antigravity selections without rewriting historical usage or gateway IDs. */
export const currentAntigravityModel = <T extends ModelRef>(ref: T): T => {
  if (ref.agent !== "antigravity" || ref.profileId !== undefined) return ref;
  switch (ref.model) {
    case "gemini-4-argon":
      return { ...ref, model: "gemini-4-carbon" };
    case "gemini-pro-orchestrator-argon":
      return { ...ref, model: "gemini-pro-orchestrator" };
    default:
      return ref;
  }
};

/** A model the composer's model picker offers for an agent (and gateway profile). */
export const AgentModel = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  description: Schema.optionalKey(Schema.String),
  supportsEffort: Schema.Boolean,
  /** Explicitly advertised input modalities; absent is unknown, not text-only or entitled. */
  inputModalities: Schema.optionalKey(Schema.Array(Schema.Literals(["text", "image"]))),
  /** CLI-advertised processing modes; no account entitlement is inferred. */
  speeds: Schema.optionalKey(Schema.Array(SpeedMode)),
  /** The selectable reasoning efforts; present when `supportsEffort`. */
  efforts: Schema.optionalKey(Schema.Array(ReasoningVariant)),
  /**
   * The gateway lists no efforts for it, so `efforts` are the ones a gateway at worst ignores,
   * offered without knowing which it takes.
   */
  effortsUnlisted: Schema.optionalKey(Schema.Literal(true)),
  isDefault: Schema.optionalKey(Schema.Boolean),
  /**
   * The model id an alias row runs (`opus` → `claude-opus-5-6`), so a thread recorded on that id
   * still counts as offered.
   */
  resolvedId: Schema.optionalKey(Schema.String),
  /** Why it may not work here, for the picker to say beside it: the agent doesn't know it. */
  warning: Schema.optionalKey(Schema.String),
});
export type AgentModel = typeof AgentModel.Type;

export const ModelList = Schema.Struct({ models: Schema.Array(AgentModel) });
export type ModelList = typeof ModelList.Type;

/**
 * The agents after Claude Code and Codex that an unset choice is discovered on, in order, asked
 * only when neither of those lists a model. Their sign-ins are their own subscriptions too.
 */
export const LATER_DEFAULT_AGENTS = ["antigravity", "grok"] as const;
export type LaterDefaultAgent = (typeof LATER_DEFAULT_AGENTS)[number];

/**
 * An unset choice prefers current, discovered subscription models; never invents account access.
 * Claude Code first, then Codex, then `later`'s agents in `LATER_DEFAULT_AGENTS` order, each on the
 * model its CLI starts on (`isDefault`), else its first.
 */
export const localSubscriptionDefault = (
  claude: ReadonlyArray<AgentModel> | undefined,
  codex: ReadonlyArray<AgentModel> | undefined,
  later: Partial<Record<LaterDefaultAgent, ReadonlyArray<AgentModel> | undefined>> = {},
): ModelRef | undefined => {
  for (const [agent, models] of [
    ["claude", claude],
    ["codex", codex],
  ] as const) {
    const current =
      agent === "codex"
        ? ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.2-astra"]
            .map((id) => models?.find((row) => row.id === id))
            .find(Boolean)
        : undefined;
    const model = current ?? models?.find((row) => row.isDefault) ?? models?.[0];
    if (model !== undefined) return { agent, model: model.id, speed: "standard" };
  }
  for (const agent of LATER_DEFAULT_AGENTS) {
    const models = later[agent];
    const model = models?.find((row) => row.isDefault) ?? models?.[0];
    if (model !== undefined) return { agent, model: model.id };
  }
  return undefined;
};

/**
 * A model id found in the user's own agent configuration, offered in Settings as a custom model to
 * add. A hint, not a discovery: no agent advertises an early-access model, so the only trace of one
 * is where the user already used it.
 */
export const ModelSuggestion = Schema.Struct({
  agent: AgentKind,
  id: Schema.NonEmptyString,
  /** Where it was found, for the button's tooltip, e.g. `~/.claude/settings.json`. */
  source: Schema.String,
});
export type ModelSuggestion = typeof ModelSuggestion.Type;

export const ModelSuggestions = Schema.Struct({ suggestions: Schema.Array(ModelSuggestion) });
export type ModelSuggestions = typeof ModelSuggestions.Type;

const bare = (value: string) => value.replace(/\[1m\]$/i, "");

/** Match an alias's resolved id without inventing support from a provider/model name. */
export const modelSpeeds = (
  models: ReadonlyArray<AgentModel> | undefined,
  id: string,
): ReadonlyArray<SpeedMode> => {
  return (
    models?.find(
      (row) => row.id === id || (row.resolvedId !== undefined && bare(row.resolvedId) === bare(id)),
    )?.speeds ?? []
  );
};

/** Fast must be explicitly advertised. The CLI still owns availability and billing checks. */
export const fastSelectionProblem = (
  model: ModelRef,
  models: ReadonlyArray<AgentModel>,
): string | undefined =>
  model.speed === "fast" && !modelSpeeds(models, model.model).includes("fast")
    ? `Fast mode is not advertised for ${model.model} by this CLI. Select Standard or a supported model.`
    : undefined;
