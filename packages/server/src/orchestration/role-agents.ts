import type { AgentKind } from "@gram/contracts";

const OPTIONAL_ROLE_AGENTS: ReadonlyArray<AgentKind> = ["grok", "antigravity"];

/**
 * The agents `GRAM_ROLE_AGENTS` (a comma list) adds to the orchestrator role. Only Grok Build and
 * Antigravity may be named, and only a deployment whose sessions load no user config of their own
 * should. Both are workers without it (`ADMITTED`); naming one adds the orchestrator role. Neither
 * holds the outward gate, so wherever one applies their sessions are refused
 * (`gatedRoleRefusal`): they work only at Full autonomy, with no decision hook on.
 */
export const roleAgentsFrom = (value: string | undefined): ReadonlyArray<AgentKind> =>
  OPTIONAL_ROLE_AGENTS.filter((agent) =>
    (value ?? "").split(",").some((entry) => entry.trim().toLowerCase() === agent),
  );

/** The agents this deployment's `GRAM_ROLE_AGENTS` adds to the orchestrator role. */
export const ROLE_AGENTS = roleAgentsFrom(process.env["GRAM_ROLE_AGENTS"]);
