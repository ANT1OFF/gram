import type { AgentKind } from "@gram/contracts";
import type { OpenSessionOptions } from "./host.ts";

/** The only tools of Claude Code's own a read-only session has: they read files, and nothing else. */
export const READ_ONLY_TOOLS: ReadonlyArray<string> = ["Read", "Grep", "Glob"];

/** What a tool call outside `READ_ONLY_TOOLS` is refused with, should the agent still make one. */
export const READ_ONLY_REFUSAL =
  "This is a side chat: it can read files and answer, and do nothing else.";

/** Why `agent` can't hold a read-only session (`OpenSessionOptions.readOnly`); absent when it can. */
export const readOnlyRefusal = (agent: AgentKind): string | undefined =>
  agent === "claude" || agent === "codex" || agent === "opencode"
    ? undefined
    : "Side chats work with Claude Code, Codex and OpenCode for now.";

/**
 * `o` as an agent opens it when it is read-only: confined, in a mode that asks for what it isn't
 * allowed rather than doing it, and with no app tools, MCP server, browser or gate of its own. As it
 * is when it isn't.
 */
export const asReadOnly = (o: OpenSessionOptions): OpenSessionOptions => {
  if (o.readOnly !== true) return o;
  const {
    appTools: _appTools,
    remoteAppTools: _remoteAppTools,
    mcp: _mcp,
    mcpServer: _mcpServer,
    sharedMcpServers: _sharedMcpServers,
    mcpAllowlist: _mcpAllowlist,
    outwardGate: _outwardGate,
    gateConnectors: _gateConnectors,
    outwardLog: _outwardLog,
    dreamFilesOnly: _dreamFilesOnly,
    dreamGuided: _dreamGuided,
    peerMessaging: _peerMessaging,
    browserSurfaces: _browserSurfaces,
    browserScope: _browserScope,
    ...rest
  } = o;
  return {
    ...rest,
    audience: "plain",
    permissionMode: "default",
    confineWrites: true,
    noBlockingAsk: true,
    browser: false,
  };
};
