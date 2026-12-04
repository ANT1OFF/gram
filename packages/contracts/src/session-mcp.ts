import * as Schema from "effect/Schema";

/** A shared server as a session is given it (`OpenSessionOptions.sharedMcpServers`). */
export const SessionMcpServer = Schema.Union([
  Schema.Struct({ type: Schema.Literal("http"), name: Schema.String, url: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("stdio"),
    name: Schema.String,
    command: Schema.String,
    args: Schema.Array(Schema.String),
  }),
]);
export type SessionMcpServer = typeof SessionMcpServer.Type;
