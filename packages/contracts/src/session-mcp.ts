import * as Schema from "effect/Schema";

/**
 * A shared server as a session is given it (`OpenSessionOptions.sharedMcpServers`). A stdio
 * server's `env` holds the values Gram keeps for it: they go into the agent's own MCP config for
 * that server and nowhere else, never on a command line, never to another machine.
 */
export const SessionMcpServer = Schema.Union([
  Schema.Struct({ type: Schema.Literal("http"), name: Schema.String, url: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("stdio"),
    name: Schema.String,
    command: Schema.String,
    args: Schema.Array(Schema.String),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
]);
export type SessionMcpServer = typeof SessionMcpServer.Type;
