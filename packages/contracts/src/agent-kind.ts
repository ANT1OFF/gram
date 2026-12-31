import * as Schema from "effect/Schema";

/**
 * The coding agents Gram runs: Claude Code, Codex, OpenCode, Grok Build and Antigravity. It ran
 * GitHub Copilot (`copilot`) once: kept threads and usage still name it, and no session opens on it.
 */
export const AgentKind = Schema.Literals([
  "claude",
  "codex",
  "opencode",
  "grok",
  "antigravity",
  "copilot",
]);
export type AgentKind = typeof AgentKind.Type;
