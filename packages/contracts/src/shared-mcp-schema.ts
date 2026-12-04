import * as Schema from "effect/Schema";
import { AgentKind } from "./agent-kind.ts";
import { McpServerName } from "./connectors-config.ts";

/**
 * A variable a stdio server is started with, whose value Gram keeps in its key vault: the list
 * names it and never holds it.
 */
export const SharedEnvName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
);

/**
 * A header an http server's key goes in, whose value Gram keeps in its key vault and adds in its
 * proxy: the list names it and never holds it.
 */
export const SharedHeaderName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/),
);

/**
 * Where a shared server is reached, or what runs it. An http server's `headers` and a stdio
 * server's `env` name the values Gram keeps, bound to its address (`sharedAddress`).
 */
export const SharedMcpTransport = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("http"),
    url: Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/)),
    headers: Schema.optionalKey(Schema.Array(SharedHeaderName)),
  }),
  Schema.Struct({
    type: Schema.Literal("stdio"),
    command: Schema.String.check(Schema.isMinLength(1)),
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    env: Schema.optionalKey(Schema.Array(SharedEnvName)),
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
  /** Gram couldn't read its key store, so it can't say which values are set; none is given. */
  valuesUnread: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Where a stdio server with values isn't given even so: OpenCode (it would hand them to every
   * program it starts), a folder the person hasn't said they trust (a launcher could run the
   * folder's own program), and Claude Code before 2.1.330 (it would take them on its command line).
   */
  valuesNotFor: Schema.optionalKey(
    Schema.Array(Schema.Literals(["opencode", "folder-not-trusted", "older-claude"])),
  ),
  /** Each value it names, and whether Gram has one for it as it stands; never the value. */
  values: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, set: Schema.Boolean })),
  ),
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

/**
 * `connectors.shared.setValue`: a value for `name`, which `server` (as the person was shown it,
 * stored and confirmed just so) names. Kept in the key vault and never sent back.
 */
export const SetSharedMcpValue = Schema.Struct({
  server: SharedMcpServer,
  name: Schema.String,
  value: Schema.RedactedFromValue(Schema.String),
});
export type SetSharedMcpValue = typeof SetSharedMcpValue.Type;

/** `connectors.shared.removeValue`: forget the value for `name` that `server` names. */
export const RemoveSharedMcpValue = Schema.Struct({ server: SharedMcpServer, name: Schema.String });
export type RemoveSharedMcpValue = typeof RemoveSharedMcpValue.Type;
