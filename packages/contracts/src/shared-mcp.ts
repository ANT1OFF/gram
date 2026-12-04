import * as Schema from "effect/Schema";
import { AgentKind } from "./agent-kind.ts";
import { MCP_SERVER_NAME_PATTERN, McpServerName } from "./connectors-config.ts";
import type { Thread } from "./domain.ts";
import { LOCAL_HOST_ID } from "./hosts.ts";
import { checkMcpTransport } from "./mcp-propose.ts";
import { sessionHostOf } from "./worktree-move.ts";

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
 * `connectors.shared.*` changes.
 */
export const SharedMcpServer = Schema.Struct({
  /** Stays when the server is renamed or re-pointed. */
  id: Schema.String.check(Schema.isMinLength(1)),
  name: McpServerName,
  server: SharedMcpTransport,
  /** Switched off for every agent, still listed. */
  off: Schema.optionalKey(Schema.Boolean),
  /** The agents it is switched off for; an agent not named, a new one included, gets it. */
  offFor: Schema.optionalKey(Schema.Array(AgentKind)),
  /** When it was added, in epoch milliseconds. */
  addedAt: Schema.Number,
});
export type SharedMcpServer = typeof SharedMcpServer.Type;

/** `connectors.shared.save`: a new server without `id`, else the one with that `id`, whole. */
export const SaveSharedMcpServerPayload = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.String,
  server: SharedMcpTransport,
  off: Schema.optionalKey(Schema.Boolean),
  offFor: Schema.optionalKey(Schema.Array(AgentKind)),
});
export type SaveSharedMcpServerPayload = typeof SaveSharedMcpServerPayload.Type;

export const RemoveSharedMcpServerPayload = Schema.Struct({ id: Schema.String });
export type RemoveSharedMcpServerPayload = typeof RemoveSharedMcpServerPayload.Type;

/** The list after a change. */
export const SharedMcpServerList = Schema.Struct({ servers: Schema.Array(SharedMcpServer) });
export type SharedMcpServerList = typeof SharedMcpServerList.Type;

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

/** The shared servers in `settings`, none when there are none. */
export const sharedMcpServersOf = (agents: {
  readonly sharedMcpServers?: ReadonlyArray<SharedMcpServer>;
}): ReadonlyArray<SharedMcpServer> => agents.sharedMcpServers ?? [];

/** Whether `server` is given to `agent`'s sessions. */
export const sharedServerOnFor = (server: SharedMcpServer, agent: AgentKind): boolean =>
  server.off !== true && !(server.offFor ?? []).includes(agent);

/**
 * What a session on `agent` is given of `list`, before its own lists and names narrow it: the
 * servers on for that agent. A stdio server runs a program where the session runs, so a session on
 * another machine, which may not have that program, gets only the remote ones.
 */
export const sharedServersForSession = (
  list: ReadonlyArray<SharedMcpServer>,
  agent: AgentKind,
  where: { readonly local: boolean },
): ReadonlyArray<SessionMcpServer> =>
  list.flatMap((entry): ReadonlyArray<SessionMcpServer> => {
    if (!sharedServerOnFor(entry, agent)) return [];
    const { server, name } = entry;
    if (server.type === "http") return [{ type: "http", name, url: server.url }];
    return where.local
      ? [{ type: "stdio", name, command: server.command, args: [...(server.args ?? [])] }]
      : [];
  });

/** What `thread`'s next session is given of the shared servers in `agents` (`sharedServersForSession`). */
export const sharedServersForThread = (
  agents: { readonly sharedMcpServers?: ReadonlyArray<SharedMcpServer> },
  thread: Pick<Thread, "model" | "checkout" | "currentCheckout" | "dreamHost">,
): ReadonlyArray<SessionMcpServer> =>
  sharedServersForSession(sharedMcpServersOf(agents), thread.model.agent, {
    local: sessionHostOf(thread) === LOCAL_HOST_ID,
  });

export type SharedSaveResult =
  | { readonly ok: true; readonly servers: ReadonlyArray<SharedMcpServer> }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

/**
 * `list` with `payload` saved: added when it has no `id`, else replacing that entry whole. The name
 * is unique in the list, whatever its case, and not one of `reserved` (Gram's own server's); the
 * address or command passes `checkMcpTransport`, so it carries no credential.
 */
export const saveSharedServer = (
  list: ReadonlyArray<SharedMcpServer>,
  payload: SaveSharedMcpServerPayload,
  made: { readonly id: string; readonly now: number; readonly reserved: ReadonlyArray<string> },
): SharedSaveResult => {
  const errors: Array<string> = [];
  const name = payload.name.trim();
  const existing =
    payload.id === undefined ? undefined : list.find((entry) => entry.id === payload.id);
  if (payload.id !== undefined && existing === undefined)
    return { ok: false, errors: ["That server is no longer in the list."] };
  if (!MCP_SERVER_NAME_PATTERN.test(name)) {
    errors.push("The name uses letters, digits, dashes or underscores, up to 64.");
  } else if (made.reserved.some((taken) => taken.toLowerCase() === name.toLowerCase())) {
    errors.push(`${name} is Gram's own server; pick another name.`);
  } else if (
    list.some((entry) => entry.id !== payload.id && entry.name.toLowerCase() === name.toLowerCase())
  ) {
    errors.push(`You already have a server named ${name}.`);
  }
  const checked = checkMcpTransport(payload.server);
  if (!checked.ok) errors.push(...checked.errors);
  if (errors.length > 0 || !checked.ok) return { ok: false, errors };
  const server: SharedMcpTransport =
    payload.server.type === "http"
      ? { type: "http", url: checked.url ?? payload.server.url }
      : {
          type: "stdio",
          command: payload.server.command,
          ...(payload.server.args === undefined || payload.server.args.length === 0
            ? {}
            : { args: [...payload.server.args] }),
        };
  const offFor = [...new Set(payload.offFor ?? [])];
  const saved: SharedMcpServer = {
    id: existing?.id ?? made.id,
    name,
    server,
    ...(payload.off === true ? { off: true } : {}),
    ...(offFor.length === 0 ? {} : { offFor }),
    addedAt: existing?.addedAt ?? made.now,
  };
  return {
    ok: true,
    servers:
      existing === undefined
        ? [...list, saved]
        : list.map((entry) => (entry.id === existing.id ? saved : entry)),
  };
};
