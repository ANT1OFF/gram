import type { AgentKind, AgentModel } from "@gram/contracts";

/**
 * Antigravity's orchestration presets (`gemini-pro-orchestrator`, `…-neon`, `…-argon`): aliases its
 * CLI makes up for its own multi-agent mode, where the named model leads and hands the work to
 * Antigravity's own subagents on other models. A choice of how to run, not a model of its own.
 */
export const isAntigravityTeam = (id: string): boolean => /(^|-)orchestrator(-|$)/.test(id);

/** A Claude model Antigravity serves on its own sign-in, not one of Claude Code's. */
export const isAntigravityClaude = (id: string): boolean => id.startsWith("claude-");

const TEAM_NAME = /^Orchestrator \((.+)\)$/;

const team = (model: AgentModel): AgentModel => {
  const lead = TEAM_NAME.exec(model.displayName)?.[1];
  return {
    ...model,
    displayName: lead === undefined ? model.displayName : `Agent team (${lead})`,
    description: `${lead ?? "One model"} hands the work to subagents`,
  };
};

const viaAntigravity = (model: AgentModel): AgentModel => ({
  ...model,
  description: "Via Antigravity, not Claude Code",
});

/**
 * The models a picker lists for `agent`, as a person reads them. For Antigravity: its own Gemini
 * models first, then the Claude models it serves, each saying so (`isAntigravityClaude`), then its
 * orchestration presets named for what they are (`isAntigravityTeam`). Every model stays, under the
 * id the CLI gave it; only the words and the order change. The server and the efforts read the
 * agent's own list.
 */
export const shownModels = (
  agent: AgentKind,
  models: readonly AgentModel[] | undefined,
): readonly AgentModel[] | undefined => {
  if (agent !== "antigravity" || models === undefined) return models;
  const teams = models.filter((model) => isAntigravityTeam(model.id));
  const claude = models.filter(
    (model) => isAntigravityClaude(model.id) && !isAntigravityTeam(model.id),
  );
  const own = models.filter((model) => !teams.includes(model) && !claude.includes(model));
  return [...own, ...claude.map(viaAntigravity), ...teams.map(team)];
};

/**
 * What another agent's row in the chip says under its name: only Antigravity's, whose Claude
 * models and agent teams say what they are (`shownModels`); the other agents' rows stay names alone.
 */
export const shownDescription = (agent: AgentKind, model: AgentModel): string | undefined =>
  agent === "antigravity" ? model.description : undefined;
