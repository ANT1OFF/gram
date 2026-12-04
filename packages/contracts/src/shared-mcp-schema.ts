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
 * Whether the person confirmed a stored server here: `confirmed` as it stands, `new` never, or
 * `changed` since (`confirmedAs` is what they confirmed). Only a confirmed server reaches an agent.
 */
export const SharedServerStatus = Schema.Literals(["confirmed", "new", "changed"]);
export type SharedServerStatus = typeof SharedServerStatus.Type;

export const SharedMcpServerEntry = Schema.Struct({
  server: SharedMcpServer,
  status: SharedServerStatus,
  confirmedAs: Schema.optionalKey(SharedMcpServer),
  /** The workspaces whose Connectors filter leaves it out. */
  leftOutIn: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type SharedMcpServerEntry = typeof SharedMcpServerEntry.Type;

/** The list as it is stored, each entry with its status, and the list's `revision`. */
export const SharedMcpServerState = Schema.Struct({
  entries: Schema.Array(SharedMcpServerEntry),
  revision: Schema.String,
});
export type SharedMcpServerState = typeof SharedMcpServerState.Type;

/**
 * `connectors.shared.confirm`: the server exactly as the person was shown it, which the server
 * confirms only while it is stored just so.
 */
export const ConfirmSharedMcpServer = Schema.Struct({ server: SharedMcpServer });
export type ConfirmSharedMcpServer = typeof ConfirmSharedMcpServer.Type;
