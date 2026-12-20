import type { AgentKind } from "@gram/contracts";

const OPTIONAL_ROLE_AGENTS: ReadonlyArray<AgentKind> = ["grok", "antigravity"];

/**
 * Recognize legacy GRAM_ROLE_AGENTS values. Both agents now ship with the role.
 * This setting cannot add other agents or override the workspace gate.
 */
export const roleAgentsFrom = (value: string | undefined): ReadonlyArray<AgentKind> =>
  OPTIONAL_ROLE_AGENTS.filter((agent) =>
    (value ?? "").split(",").some((entry) => entry.trim().toLowerCase() === agent),
  );
