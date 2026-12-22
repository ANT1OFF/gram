import type { SessionMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { type AgentConnectors, BUILT_IN_TOGGLE_REASON, type ConnectorStatus } from "../host.ts";
import { unavailable } from "./open-failure.ts";
import type { ListMcpServerStatusResponse } from "./protocol/v2/ListMcpServerStatusResponse.ts";
import type { McpServerConnectionStatus } from "./protocol/v2/McpServerConnectionStatus.ts";
import type { McpServerStatus } from "./protocol/v2/McpServerStatus.ts";
import type { CodexRpc } from "./rpc.ts";
import { codexOneServerStatusSupported } from "./version.ts";

/** A session's server as a thread's `config.mcp_servers` override takes it, on or off. */
export const codexServerOf = (server: SessionMcpServer, enabled: boolean) =>
  server.type === "http"
    ? {
        enabled,
        url: server.url,
        ...(server.headers === undefined ? {} : { http_headers: { ...server.headers } }),
      }
    : {
        enabled,
        command: server.command,
        args: [...server.args],
        ...(server.env === undefined ? {} : { env: { ...server.env } }),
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

/**
 * Every server's status, or `serverName`'s alone. Listing them all can make Codex open a new, short
 * connection to several servers, so it isn't for polling. One server of a thread is read from the
 * connection that thread already has.
 */
export const listServerStatus = (rpc: CodexRpc, threadId?: string, serverName?: string) =>
  Effect.gen(function* () {
    const all: Array<McpServerStatus> = [];
    let cursor: string | null = null;
    do {
      const page: ListMcpServerStatusResponse = yield* rpc.request("mcpServerStatus/list", {
        ...(threadId === undefined ? {} : { threadId }),
        ...(serverName === undefined ? {} : { serverName }),
        detail: "toolsAndAuthOnly",
        ...(cursor === null ? {} : { cursor }),
      });
      all.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor !== null);
    return all;
  });

/** How a thread's connectors are read: all of them, and only some where its CLI can. */
export const codexConnectorReads = (thread: {
  readonly rpc: CodexRpc;
  readonly threadId: string;
  readonly cliVersion: string | undefined;
  readonly shown: (status: McpServerStatus) => ConnectorStatus;
}): Pick<AgentConnectors, "status" | "statusOf"> => {
  const read = (serverName?: string) =>
    listServerStatus(thread.rpc, thread.threadId, serverName).pipe(
      Effect.mapError(unavailable("Codex couldn't list its connectors")),
      Effect.map((statuses) => statuses.map(thread.shown)),
    );
  return {
    status: read(),
    ...(codexOneServerStatusSupported(thread.cliVersion)
      ? {
          statusOf: (names: ReadonlyArray<string>) =>
            Effect.forEach(names, read, { concurrency: "unbounded" }).pipe(
              Effect.map((found) => found.flat()),
            ),
        }
      : {}),
  };
};
