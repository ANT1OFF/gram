import type { AgentKind } from "@gram/contracts";

import { useEmbedShell } from "@/embed/store";

/**
 * The agent kinds that may orchestrate, and run memory updates. Mirrors the server's `ADMITTED` in
 * `packages/server/src/orchestration/rules.ts`, which is the authority: a pick outside it is
 * refused there. Kept here, and only here, so the pickers don't offer what would be refused.
 */
export const ADMITTED_AGENTS: readonly AgentKind[] = ["claude", "codex"];

/** The agent kinds that may work, as the server's `ADMITTED.worker` has them. */
export const WORKER_AGENTS: readonly AgentKind[] = [
  ...ADMITTED_AGENTS,
  "antigravity",
  "grok",
  "opencode",
];

/**
 * Agents whose outward approval gate has harness-wide gaps (the server's `holdsNoGate`): a worker
 * on one runs only at Full autonomy.
 */
export const FULL_ONLY_AGENTS: readonly AgentKind[] = ["antigravity", "grok", "opencode"];

/** A role's agents, with the ones an embedding app adds where its server admits them. */
export const admittedAgents = (
  roleAgents: readonly AgentKind[],
  role: "orchestrator" | "worker" = "orchestrator",
): readonly AgentKind[] => {
  const own = role === "worker" ? WORKER_AGENTS : ADMITTED_AGENTS;
  const added = roleAgents.filter((agent) => !own.includes(agent));
  return added.length === 0 ? own : [...own, ...added];
};

/** The agents the pickers offer for the role here. */
export const useAdmittedAgents = (
  role: "orchestrator" | "worker" = "orchestrator",
): readonly AgentKind[] =>
  admittedAgents(
    useEmbedShell((s) => s.roleAgents),
    role,
  );
