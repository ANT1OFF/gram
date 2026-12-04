import * as Schema from "effect/Schema";

/**
 * A shared server as a session is given it (`OpenSessionOptions.sharedMcpServers`). A stdio
 * server's `env` holds the values Gram keeps for it: they go into the agent's own MCP config for
 * that server and nowhere else, never on a command line, never to another machine. An http
 * server with a key is reached through Gram's proxy, so the agent never holds the key.
 */
export const SessionMcpServer = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("http"),
    name: Schema.String,
    url: Schema.String,
    /** Headers the agent sends: the session's token for Gram's proxy, never a server's key. */
    headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    /**
     * Reached through Gram's proxy, which adds the key Gram keeps for it. The session opens with
     * the proxy's address and token in place of `url` (`throughSharedProxy`), never this one.
     */
    viaProxy: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("stdio"),
    name: Schema.String,
    command: Schema.String,
    args: Schema.Array(Schema.String),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
]);
export type SessionMcpServer = typeof SessionMcpServer.Type;
