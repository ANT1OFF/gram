import * as Schema from "effect/Schema";
import { AgentKind } from "./agent-kind.ts";

/** Server names accepted by `claude mcp`. */
export const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const McpServerName = Schema.String.check(Schema.isPattern(MCP_SERVER_NAME_PATTERN));

/**
 * Where a shared server is reached, or what runs it. No header or env values: a server that needs
 * a key stays in an agent's own config for now.
 */
export const SharedMcpTransport = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("http"),
    url: Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/)),
  }),
  Schema.Struct({
    type: Schema.Literal("stdio"),
    command: Schema.String.check(Schema.isMinLength(1)),
    args: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
]);
export type SharedMcpTransport = typeof SharedMcpTransport.Type;

/**
 * An MCP server Gram keeps itself and gives every agent it runs when a session starts, beside the
 * servers each agent has in its own config. Kept in `AgentSettings.sharedMcpServers`, which only
 * `connectors.shared.set` changes.
 */
export const SharedMcpServer = Schema.Struct({
  /** Unique in the list, whatever its case. */
  name: McpServerName,
  server: SharedMcpTransport,
  /** Switched off for every agent, still listed. */
  off: Schema.optionalKey(Schema.Boolean),
  /** The agents it is switched off for; an agent not named, a new one included, gets it. */
  offFor: Schema.optionalKey(Schema.Array(AgentKind)),
});
export type SharedMcpServer = typeof SharedMcpServer.Type;

/** `connectors.shared.set`'s payload, the whole list as it should be, and its answer, as it is. */
export const SharedMcpServerList = Schema.Struct({ servers: Schema.Array(SharedMcpServer) });
export type SharedMcpServerList = typeof SharedMcpServerList.Type;
