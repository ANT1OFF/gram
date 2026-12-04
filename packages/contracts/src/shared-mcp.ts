import type { AgentKind } from "./agent-kind.ts";
import type { Thread } from "./domain.ts";
import { LOCAL_HOST_ID } from "./hosts.ts";
import { connectorListed } from "./workspaces.ts";
import { checkMcpTransport, type CommandPlatform } from "./mcp-checks.ts";
import type { SessionMcpServer } from "./session-mcp.ts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { MCP_SERVER_NAME_PATTERN } from "./connectors-config.ts";
import { SharedMcpServer, type SharedMcpTransport } from "./shared-mcp-schema.ts";
import { sessionHostOf } from "./worktree-move.ts";

const decodeServer = Schema.decodeUnknownOption(SharedMcpServer);

/** The shared servers in `agents` settings, decoded; one that doesn't decode is left out. */
export const sharedMcpServersOf = (agents: {
  readonly sharedMcpServers?: ReadonlyArray<unknown>;
}): ReadonlyArray<SharedMcpServer> =>
  (agents.sharedMcpServers ?? []).flatMap((entry) => Option.toArray(decodeServer(entry)));

/** Whether `server` is given to `agent`'s sessions. */
export const sharedServerOnFor = (server: SharedMcpServer, agent: AgentKind): boolean =>
  server.off !== true && !(server.offFor ?? []).includes(agent);

/** What a session is opened with that decides which shared servers it takes. */
export interface SharedServerSession {
  readonly agent: AgentKind;
  /** The session runs on this machine, where the list was made. */
  readonly local: boolean;
  readonly audience: "plain" | "orchestrator" | "worker" | "dream";
  /** A confined session (`confineWrites`): a memory update's. */
  readonly confined: boolean;
  readonly mcpAllowlist?: ReadonlyArray<string> | undefined;
  readonly mcpDenylist?: ReadonlyArray<string> | undefined;
  /** The session's one profile or machine server, whose name stays its own. */
  readonly mcpServer?: { readonly name: string } | undefined;
}

/** Names a shared server can't take: Gram's app tools are served as `gram` or `gram<suffix>`. */
export const reservedSharedName = (name: string): boolean => name.toLowerCase().startsWith("gram");

/**
 * The shared servers in `list` a session takes, decided here and nowhere else, before anything is
 * sent to the host that runs it:
 *
 * - only a session on this machine: a remote address or a program may not mean the same thing on
 *   another one (`localhost`, a private address, a program it lacks);
 * - none for a confined session or a memory update;
 * - none for an orchestrator unless its connectors are listed (an allowlist): it runs unattended
 *   and re-reads its tools all session, whatever its agent;
 * - only those on for its agent, kept by its allow and deny lists (by name or address, a deny
 *   winning), with a name neither reserved nor its profile or machine server's.
 */
export const sharedServersForSession = (
  list: ReadonlyArray<SharedMcpServer>,
  session: SharedServerSession,
): ReadonlyArray<SessionMcpServer> => {
  if (!session.local || session.confined || session.audience === "dream") return [];
  if (session.audience === "orchestrator" && session.mcpAllowlist === undefined) return [];
  const taken = session.mcpServer?.name.toLowerCase();
  return list.flatMap((entry): ReadonlyArray<SessionMcpServer> => {
    const { server, name } = entry;
    const url = server.type === "http" ? server.url : undefined;
    const identity = url === undefined ? { name } : { name, url };
    if (
      !sharedServerOnFor(entry, session.agent) ||
      reservedSharedName(name) ||
      name.toLowerCase() === taken ||
      (session.mcpAllowlist !== undefined && !connectorListed(session.mcpAllowlist, identity)) ||
      connectorListed(session.mcpDenylist ?? [], identity)
    )
      return [];
    return server.type === "http"
      ? [{ type: "http", name, url: server.url }]
      : [{ type: "stdio", name, command: server.command, args: [...(server.args ?? [])] }];
  });
};

/** `sharedServersForSession` for `thread`'s next session, opened with `policy`. */
export const sharedServersForThread = (
  agents: { readonly sharedMcpServers?: ReadonlyArray<unknown> },
  thread: Pick<Thread, "model" | "checkout" | "currentCheckout" | "dreamHost" | "role">,
  policy: Omit<SharedServerSession, "agent" | "local" | "confined"> & {
    readonly confineWrites?: boolean | undefined;
    /** The thread's policy couldn't place it under its workspace's filter: it gets none. */
    readonly noSharedServers?: boolean | undefined;
  },
): ReadonlyArray<SessionMcpServer> =>
  policy.noSharedServers === true
    ? []
    : sharedServersForSession(sharedMcpServersOf(agents), {
        ...policy,
        agent: thread.model.agent,
        local: sessionHostOf(thread) === LOCAL_HOST_ID,
        audience: thread.role === "dream" ? "dream" : policy.audience,
        confined: policy.confineWrites === true,
      });

export type SharedCheck =
  | { readonly ok: true; readonly servers: ReadonlyArray<SharedMcpServer> }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

const transportOf = (server: SharedMcpTransport, url: string | undefined): SharedMcpTransport =>
  server.type === "http"
    ? { type: "http", url: url ?? server.url }
    : {
        type: "stdio",
        command: server.command,
        ...(server.args === undefined || server.args.length === 0
          ? {}
          : { args: [...server.args] }),
      };

/**
 * `servers` checked whole, as `connectors.shared.set` stores them: each name valid, unique in the
 * list whatever its case, and not Gram's own (`reservedSharedName`); each address or command
 * through `checkMcpTransport`, so none carries a credential. A URL comes back as `URL` reads it.
 */
export const checkSharedServers = (
  servers: ReadonlyArray<SharedMcpServer>,
  platform: CommandPlatform = "posix",
): SharedCheck => {
  const errors: Array<string> = [];
  const seen = new Set<string>();
  const checkedServers = servers.map((entry): SharedMcpServer => {
    const name = entry.name.trim();
    const key = name.toLowerCase();
    if (!MCP_SERVER_NAME_PATTERN.test(name)) {
      errors.push(
        `${name || "A server"}: the name uses letters, digits, dashes or underscores, up to 64.`,
      );
    } else if (reservedSharedName(name)) {
      errors.push(`${name}: names starting with "gram" are Gram's own; pick another.`);
    } else if (seen.has(key)) {
      errors.push(`You already have a server named ${name}.`);
    }
    seen.add(key);
    const checked = checkMcpTransport(entry.server, platform);
    if (!checked.ok) errors.push(...checked.errors.map((error) => `${name}: ${error}`));
    const offFor = [...new Set(entry.offFor ?? [])];
    return {
      name,
      server: transportOf(entry.server, checked.ok ? checked.url : undefined),
      ...(entry.off === true ? { off: true } : {}),
      ...(offFor.length === 0 ? {} : { offFor }),
    };
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, servers: checkedServers };
};

/**
 * The list in one canonical text, key order fixed, for telling two lists apart: its revision here,
 * and the digest the server keeps of the list the person confirmed.
 */
export const canonicalSharedList = (servers: ReadonlyArray<SharedMcpServer>): string =>
  JSON.stringify(servers.map(canonicalEntry));

const canonicalEntry = (entry: SharedMcpServer) => [
  entry.name,
  entry.server.type,
  entry.server.type === "http" ? entry.server.url : entry.server.command,
  entry.server.type === "stdio" ? (entry.server.args ?? []) : [],
  entry.off === true,
  [...(entry.offFor ?? [])].toSorted(),
];

/** Whether `a` and `b` are the same server, written alike. */
export const sameSharedServer = (a: SharedMcpServer, b: SharedMcpServer | undefined): boolean =>
  b !== undefined && JSON.stringify(canonicalEntry(a)) === JSON.stringify(canonicalEntry(b));

/** The entries of `stored` the person confirmed as they stand (`confirmed`): all an agent gets. */
export const confirmedSharedServers = (
  stored: ReadonlyArray<SharedMcpServer>,
  confirmed: ReadonlyArray<SharedMcpServer>,
): ReadonlyArray<SharedMcpServer> =>
  stored.filter((entry) =>
    sameSharedServer(
      entry,
      confirmed.find((each) => each.name === entry.name),
    ),
  );

/**
 * What a save of `next` over `stored` leaves confirmed, from `confirmed`. A save confirms what the
 * person did in it: a server it adds, and a change to one they had confirmed. It never confirms a
 * stored server they hadn't, new or changed: that takes `connectors.shared.confirm`, one by one.
 */
export const confirmedAfterSave = (
  stored: ReadonlyArray<SharedMcpServer>,
  confirmed: ReadonlyArray<SharedMcpServer>,
  next: ReadonlyArray<SharedMcpServer>,
): ReadonlyArray<SharedMcpServer> =>
  next.flatMap((entry) => {
    const before = stored.find((each) => each.name === entry.name);
    const agreed = confirmed.find((each) => each.name === entry.name);
    if (before === undefined || sameSharedServer(before, agreed)) return [entry];
    return agreed === undefined ? [] : [agreed];
  });

/**
 * Which version of the list a change was made from, so a save from a window that read an older
 * one is refused rather than undo what changed since. Not a seal: a 64-bit FNV-1a of
 * `canonicalSharedList`.
 */
export const sharedListRevision = (servers: ReadonlyArray<SharedMcpServer>): string => {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(canonicalSharedList(servers))) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
};
