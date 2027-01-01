import { FULL_ONLY_ORCHESTRATORS, type AgentKind, type Autonomy } from "@gram/contracts";

/** Agents that run memory updates. */
export const DREAM_AGENTS: readonly AgentKind[] = ["claude", "codex"];

/** Agents that may orchestrate at every autonomy level. */
export const ADMITTED_AGENTS: readonly AgentKind[] = [...DREAM_AGENTS, "opencode", "antigravity"];

/** Agents that may orchestrate or work once pushes and merges are set to Allow. */
export const WORKER_AGENTS: readonly AgentKind[] = [...ADMITTED_AGENTS, ...FULL_ONLY_ORCHESTRATORS];

/** The server still checks host policy and the current charter before each open. */
export const orchestratorsAt = (autonomy: Autonomy | undefined): readonly AgentKind[] =>
  autonomy === "full" ? WORKER_AGENTS : ADMITTED_AGENTS;

/** Agents whose outward approval gate has harness-wide gaps (the server's holdsNoGate). */
export const FULL_ONLY_AGENTS: readonly AgentKind[] = FULL_ONLY_ORCHESTRATORS;
