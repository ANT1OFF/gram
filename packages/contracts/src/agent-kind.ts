import * as Schema from "effect/Schema";

/** The coding agents Gram runs: Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot. */
export const AgentKind = Schema.Literals([
  "claude",
  "codex",
  "opencode",
  "grok",
  "antigravity",
  "copilot",
]);
export type AgentKind = typeof AgentKind.Type;
