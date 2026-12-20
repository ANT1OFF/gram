import { FULL_ONLY_ORCHESTRATORS, type AgentKind, type Autonomy } from "@gram/contracts";

/** Agents that may orchestrate at every autonomy level and run memory updates. */
export const ADMITTED_AGENTS: readonly AgentKind[] = ["claude", "codex"];

const ORCHESTRATORS: readonly AgentKind[] = [...ADMITTED_AGENTS, ...FULL_ONLY_ORCHESTRATORS];

/** The server still checks host policy and the current charter before each open. */
export const orchestratorsAt = (autonomy: Autonomy | undefined): readonly AgentKind[] =>
  autonomy === "full" ? ORCHESTRATORS : ADMITTED_AGENTS;

export const WORKER_AGENTS: readonly AgentKind[] = [...ORCHESTRATORS, "opencode"];

/** Agents whose outward approval gate has harness-wide gaps (the server's holdsNoGate). */
export const FULL_ONLY_AGENTS: readonly AgentKind[] = [...FULL_ONLY_ORCHESTRATORS, "opencode"];
