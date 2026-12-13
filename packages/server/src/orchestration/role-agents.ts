import type { AgentKind } from "@gram/contracts";

const OPTIONAL_ROLE_AGENTS: ReadonlyArray<AgentKind> = ["grok", "antigravity"];

/**
 * GRAM_ROLE_AGENTS can add Grok Build to the orchestrator role. Keep accepting Antigravity
 * for existing deployments. Both need Full autonomy with no decision hook.
 */
export const roleAgentsFrom = (value: string | undefined): ReadonlyArray<AgentKind> =>
  OPTIONAL_ROLE_AGENTS.filter((agent) =>
    (value ?? "").split(",").some((entry) => entry.trim().toLowerCase() === agent),
  );

/** The agents this deployment's `GRAM_ROLE_AGENTS` adds to the orchestrator role. */
export const ROLE_AGENTS = roleAgentsFrom(process.env["GRAM_ROLE_AGENTS"]);
