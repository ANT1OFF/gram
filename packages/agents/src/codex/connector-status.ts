import type { SessionMcpServer } from "@gram/contracts";
import { neutralMcpFolder } from "./mcp-folder.ts";
import { BUILT_IN_TOGGLE_REASON, type ConnectorStatus } from "../host.ts";
import type { McpServerConnectionStatus } from "./protocol/v2/McpServerConnectionStatus.ts";
import type { McpServerStatus } from "./protocol/v2/McpServerStatus.ts";

/**
 * A session's server as a thread's `config.mcp_servers` override takes it, on or off; one that
 * carries values runs in Gram's own empty folder (`neutralMcpFolder`), not the session's.
 */
export const codexServerOf = (server: SessionMcpServer, enabled: boolean) =>
  server.type === "http"
    ? { enabled, url: server.url }
    : {
        enabled,
        command: server.command,
        args: [...server.args],
        ...(server.env === undefined ? {} : { env: { ...server.env }, cwd: neutralMcpFolder() }),
      };

/** Why Codex can't reconnect one server on its own. */
export const CODEX_RECONNECT_REASON = "Codex reconnects its MCP servers when the thread restarts.";

const CONNECTION_STATE: Record<McpServerConnectionStatus, ConnectorStatus["status"]> = {
  notStarted: "pending",
  starting: "pending",
  connected: "connected",
  authenticationRequired: "needs-auth",
  failed: "failed",
  cancelled: "failed",
  disabled: "disabled",
};

/** One of Codex's server statuses as a connector's. */
export const toConnectorStatus = (status: McpServerStatus, builtIn: boolean): ConnectorStatus => ({
  name: status.name,
  status: status.runtimeStatus === null ? "pending" : CONNECTION_STATE[status.runtimeStatus],
  ...(status.toolsError === null ? {} : { error: status.toolsError }),
  ...(builtIn || status.pluginId !== null ? {} : { scope: "user" }),
  reconnectUnavailable: CODEX_RECONNECT_REASON,
  ...(builtIn ? { builtIn: true, toggleUnavailable: BUILT_IN_TOGGLE_REASON } : {}),
});
