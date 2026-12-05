import type { AgentKind } from "@gram/contracts";

const OPTIONAL_ROLE_AGENTS: ReadonlyArray<AgentKind> = ["grok", "antigravity"];

/**
 * The agents `GRAM_ROLE_AGENTS` (a comma list) adds to the orchestrator and worker roles. Only
 * Grok Build and Antigravity may be named, and only a deployment whose sessions load no user config
 * of their own should. Role admission also checks the workspace's autonomy. These harnesses can
 * work at Full autonomy and are refused where a workspace requires the outward gate.
 */
export const roleAgentsFrom = (value: string | undefined): ReadonlyArray<AgentKind> =>
  OPTIONAL_ROLE_AGENTS.filter((agent) =>
    (value ?? "").split(",").some((entry) => entry.trim().toLowerCase() === agent),
  );

/** The agents this deployment's `GRAM_ROLE_AGENTS` adds to the roles. */
export const ROLE_AGENTS = roleAgentsFrom(process.env["GRAM_ROLE_AGENTS"]);
