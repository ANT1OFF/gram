import type { OpenSessionOptions } from "../host.ts";
import { withPeerMessaging } from "./env.ts";
import type { HookJSONOutput } from "@anthropic-ai/claude-agent-sdk";

/**
 * What a session opened with `confineWrites` doesn't get: anything that writes or reaches out
 * without naming a path the permission mode can check, such as an Artifact publish to claude.ai. The file tools stay, and under
 * `acceptEdits` they write unasked only inside the session's folders. Removed from the model's
 * context, not merely denied, so it plans around the file tools instead of asking for a shell.
 */
export const CONFINED_DISALLOWED: ReadonlyArray<string> = [
  "Bash",
  "BashOutput",
  "KillShell",
  "PowerShell",
  "WebFetch",
  "WebSearch",
  "Task",
  "NotebookEdit",
  "Artifact",
];

/**
 * What a session opened with `confineWrites` takes of the MCP servers: only Gram's own
 * in-process one, which goes in through `mcpServers`. The user's servers, a project's `.mcp.json`,
 * plugins and claude.ai connectors could each write or reach out where `CONFINED_DISALLOWED` took
 * that away. `strictMcpConfig` is what holds: an empty `allowedMcpServers` alone is unioned with
 * any other settings file's list, a branch's own `.claude/settings.json` included (verified on
 * SDK 0.3.284). The allowlist and the claude.ai opt-out stay as a second layer.
 */
export const CONFINED_MCP = {
  strictMcpConfig: true,
  allowedMcpServers: [],
  env: { ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
} as const;

/** A `PreToolUse` hook's refusal of one call, with why as the agent reads it. */
export const deniedCall = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

/** The child's variables for a session opened with `o`; `baseUrl` is an operator's model address. */
export const sessionEnv = (
  childEnv: Readonly<Record<string, string>>,
  o: Pick<OpenSessionOptions, "peerMessaging" | "pinCwd" | "confineWrites">,
  baseUrl: string | undefined,
): Record<string, string> => ({
  ...(o.peerMessaging === true ? withPeerMessaging(childEnv) : childEnv),
  ...(o.pinCwd === true ? { CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1" } : {}),
  ...(baseUrl === undefined ? {} : { ANTHROPIC_BASE_URL: baseUrl }),
  ...(o.confineWrites === true ? CONFINED_MCP.env : {}),
});
