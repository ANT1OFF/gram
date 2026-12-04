import * as Schema from "effect/Schema";
import { AgentKind } from "./agent-kind.ts";
import { McpServerName } from "./connectors-config.ts";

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

/**
 * `connectors.shared.set`'s payload: the whole list as it should be, and the `revision` of the list
 * it was made from (`sharedListRevision`), which the stored list must still have.
 */
export const SetSharedMcpServers = Schema.Struct({
  servers: Schema.Array(SharedMcpServer),
  revision: Schema.String,
});
export type SetSharedMcpServers = typeof SetSharedMcpServers.Type;

/**
 * The list as it is stored, its `revision`, and whether it is the list the person last confirmed
 * here. Agents get none of it until it is.
 */
export const SharedMcpServerState = Schema.Struct({
  servers: Schema.Array(SharedMcpServer),
  revision: Schema.String,
  confirmed: Schema.Boolean,
});
export type SharedMcpServerState = typeof SharedMcpServerState.Type;
