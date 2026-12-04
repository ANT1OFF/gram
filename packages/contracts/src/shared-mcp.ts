import type { AgentKind } from "./agent-kind.ts";
import type { Thread } from "./domain.ts";
import { LOCAL_HOST_ID } from "./hosts.ts";
import { connectorListed } from "./workspaces.ts";
import {
  checkMcpTransport,
  ENV_CHOOSING_CODE,
  EXPANSION_REFUSED,
  FILLED_IN_BY_AGENT,
  HIDDEN,
  MCP_PROPOSAL_LIMITS,
  type CommandPlatform,
} from "./mcp-checks.ts";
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
  /**
   * The person said they trust the session's folder (never assumed from silence): only there may a
   * stdio server with values run, as `npx`, `uvx` or `python -m` there may run the folder's own
   * program in place of the confirmed one.
   */
  readonly valuesFolderTrusted?: boolean | undefined;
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
  valuesOf: SharedValuesOf = () => undefined,
  signedIn: (entry: SharedMcpServer) => boolean = () => false,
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
    if (server.type === "http") {
      const http = { type: "http" as const, name, url: server.url };
      if ((server.headers ?? []).length === 0 && server.oauth !== true) return [http];
      if (valuesWithheld(session).includes("opencode")) return [];
      return sharedValuesFor(entry, valuesOf(entry)) === undefined ||
        (server.oauth === true && !signedIn(entry))
        ? []
        : [{ ...http, viaProxy: true }];
    }
    const stdio = {
      type: "stdio" as const,
      name,
      command: server.command,
      args: [...(server.args ?? [])],
    };
    if ((server.env ?? []).length === 0) return [stdio];
    if (valuesWithheld(session).length > 0) return [];
    const env = sharedValuesFor(entry, valuesOf(entry));
    return env === undefined ? [] : [{ ...stdio, env }];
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
  valuesOf?: SharedValuesOf,
  signedIn?: (entry: SharedMcpServer) => boolean,
): ReadonlyArray<SessionMcpServer> =>
  policy.noSharedServers === true
    ? []
    : sharedServersForSession(
        sharedMcpServersOf(agents),
        {
          ...policy,
          agent: thread.model.agent,
          local: sessionHostOf(thread) === LOCAL_HOST_ID,
          audience: thread.role === "dream" ? "dream" : policy.audience,
          confined: policy.confineWrites === true,
        },
        valuesOf,
        signedIn,
      );

export type SharedCheck =
  | { readonly ok: true; readonly servers: ReadonlyArray<SharedMcpServer> }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

const transportOf = (server: SharedMcpTransport, url: string | undefined): SharedMcpTransport =>
  server.type === "http"
    ? {
        type: "http",
        url: url ?? server.url,
        ...(server.headers === undefined || server.headers.length === 0
          ? {}
          : { headers: [...new Set(server.headers.map((each) => each.toLowerCase()))] }),
        ...(server.oauth === true ? { oauth: true } : {}),
      }
    : {
        type: "stdio",
        command: server.command,
        ...(server.args === undefined || server.args.length === 0
          ? {}
          : { args: [...server.args] }),
        ...(server.env === undefined || server.env.length === 0
          ? {}
          : { env: [...new Set(server.env)] }),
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
    if (entry.server.type === "stdio") {
      const env = entry.server.env ?? [];
      errors.push(...env.flatMap((each) => envNameError(name, each)));
      if (env.length > MCP_PROPOSAL_LIMITS.env)
        errors.push(`${name}: at most ${MCP_PROPOSAL_LIMITS.env} variables.`);
    } else {
      const headers = entry.server.headers ?? [];
      errors.push(...headers.flatMap((each) => headerNameError(name, each)));
      if (
        entry.server.oauth === true &&
        headers.some((each) => each.toLowerCase() === "authorization")
      )
        errors.push(
          `${name}: Gram puts the sign-in's token in Authorization, so a key can't go there.`,
        );
      if (headers.length > MCP_PROPOSAL_LIMITS.headers)
        errors.push(`${name}: at most ${MCP_PROPOSAL_LIMITS.headers} headers.`);
    }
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

const canonicalEntry = (entry: SharedMcpServer) => {
  const env = entry.server.type === "stdio" ? (entry.server.env ?? []) : [];
  const headers =
    entry.server.type === "http"
      ? [...new Set((entry.server.headers ?? []).map((each) => each.toLowerCase()))]
      : [];
  return [
    entry.name,
    entry.server.type,
    entry.server.type === "http" ? entry.server.url : entry.server.command,
    entry.server.type === "stdio" ? (entry.server.args ?? []) : [],
    entry.off === true,
    [...(entry.offFor ?? [])].toSorted(),
    ...(env.length === 0 ? [] : [{ env: [...new Set(env)].toSorted() }]),
    ...(headers.length === 0 ? [] : [{ headers: headers.toSorted() }]),
    ...(entry.server.type === "http" && entry.server.oauth === true ? [{ oauth: true }] : []),
  ];
};

/** Whether `a` and `b` are the same server, written alike. */
export const sameSharedServer = (a: SharedMcpServer, b: SharedMcpServer | undefined): boolean =>
  b !== undefined && JSON.stringify(canonicalEntry(a)) === JSON.stringify(canonicalEntry(b));

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const named = (list: ReadonlyArray<SharedMcpServer>, name: string) =>
  list.filter((each) => sameName(each.name, name));

/**
 * The entries of `stored` an agent may get: each the exact definition the person confirmed
 * (`confirmed`), under a name no other stored entry has, that still passes the checks a save runs
 * (`checkMcpTransport`). Two stored entries of one name are both withheld, so a planted twin can
 * never pass for the confirmed one; one confirmed before a check was added or tightened is withheld
 * too. The only rule delivery uses.
 */
export const confirmedSharedServers = (
  stored: ReadonlyArray<SharedMcpServer>,
  confirmed: ReadonlyArray<SharedMcpServer>,
  platform: CommandPlatform = "posix",
): ReadonlyArray<SharedMcpServer> =>
  stored.filter(
    (entry) =>
      named(stored, entry.name).length === 1 &&
      confirmed.some((agreed) => sameSharedServer(entry, agreed)) &&
      checkMcpTransport(entry.server, platform).ok,
  );

/** What the person asks to keep: the whole list from a save, or one definition they confirmed. */
export type SharedConfirmation =
  | { readonly save: ReadonlyArray<SharedMcpServer> }
  | { readonly confirm: SharedMcpServer };

export type SharedConfirmed =
  | {
      readonly ok: true;
      /** The list to store. */
      readonly list: ReadonlyArray<SharedMcpServer>;
      /** What is confirmed after it, for the key vault. */
      readonly confirmed: ReadonlyArray<SharedMcpServer>;
    }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

/** Why a confirmation was refused: what the person saw is no longer what is stored. */
export const NOT_AS_SEEN =
  "That server changed since you saw it, so nothing was confirmed. Check it and confirm again.";

/**
 * What the person's `request` confirms, over the `stored` list and what was `confirmed` before:
 * only a definition they wrote or saw, checked as a save checks it (`checkSharedServers`), and
 * kept exactly. The one place a confirmation is decided.
 *
 * - A save confirms an entry it adds under a name no stored entry has, and a change to an entry
 *   that was the only one of its name and confirmed as it stood. An entry already confirmed as it
 *   is stays so. Any other keeps only what was confirmed under its name before, so a planted or
 *   changed entry stays unconfirmed however the save treats it.
 * - A confirmation is of the definition the person was shown: it must be the only stored entry of
 *   its name, exactly as shown, and pass the checks a save runs, unchanged by them.
 */
export const confirmShared = (
  stored: ReadonlyArray<SharedMcpServer>,
  confirmed: ReadonlyArray<SharedMcpServer>,
  request: SharedConfirmation,
  platform: CommandPlatform = "posix",
): SharedConfirmed => {
  if ("confirm" in request) {
    const shown = request.confirm;
    const matches = named(stored, shown.name);
    if (matches.length !== 1 || !sameSharedServer(matches[0]!, shown))
      return { ok: false, errors: [NOT_AS_SEEN] };
    const checked = checkSharedServers([shown], platform);
    if (!checked.ok) return checked;
    if (!sameSharedServer(checked.servers[0]!, shown)) return { ok: false, errors: [NOT_AS_SEEN] };
    return {
      ok: true,
      list: stored,
      confirmed: [...confirmed.filter((each) => !sameName(each.name, shown.name)), shown],
    };
  }
  const checked = checkSharedServers(request.save, platform);
  if (!checked.ok) return checked;
  const kept = checked.servers.flatMap((entry): ReadonlyArray<SharedMcpServer> => {
    const before = named(stored, entry.name);
    const agreed = named(confirmed, entry.name);
    if (agreed.some((each) => sameSharedServer(entry, each))) return [entry];
    const ownEdit =
      before.length === 0 ||
      (before.length === 1 && agreed.some((each) => sameSharedServer(before[0]!, each)));
    return ownEdit ? [entry] : agreed;
  });
  return { ok: true, list: checked.servers, confirmed: kept };
};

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

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

const envNameError = (server: string, name: string): ReadonlyArray<string> =>
  !ENV_NAME.test(name)
    ? [`${server}: ${name || "A variable"} isn't a variable name (letters, digits, underscores).`]
    : ENV_CHOOSING_CODE.test(name)
      ? [`${server}: ${name} chooses which code the program runs, so Gram won't fill it in.`]
      : [];

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;

const HEADERS_THE_PROXY_SETS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  "proxy-authorization",
  "content-type",
  "accept",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
]);

const headerNameError = (server: string, name: string): ReadonlyArray<string> =>
  !HEADER_NAME.test(name)
    ? [`${server}: ${name || "A header"} isn't a header name.`]
    : HEADERS_THE_PROXY_SETS.has(name.toLowerCase())
      ? [`${server}: Gram sets ${name} itself, so a key can't go in it.`]
      : [];

/** The names of the values `server` takes: an http server's headers, a stdio server's env. */
export const sharedValueNames = (server: SharedMcpTransport): ReadonlyArray<string> =>
  server.type === "http"
    ? [...new Set((server.headers ?? []).map((each) => each.toLowerCase()))]
    : [...new Set(server.env ?? [])];

/**
 * What a server is bound to: an http server's URL, or a stdio server's command and arguments. A
 * value Gram keeps for a server is kept for this address and given to no other.
 */
export const sharedAddress = (server: SharedMcpTransport): string =>
  JSON.stringify(
    server.type === "http"
      ? ["http", server.url]
      : ["stdio", server.command, [...(server.args ?? [])]],
  );

/** The values Gram keeps for one address, as its key vault holds them. */
export interface SharedValues {
  /** The address they were entered for (`sharedAddress`). */
  readonly for: string;
  readonly values: Readonly<Record<string, string>>;
}

/** The values kept for `entry`'s address, or none. */
export type SharedValuesOf = (entry: SharedMcpServer) => SharedValues | undefined;

/**
 * The values `entry` is given (a stdio server's env, the headers Gram's proxy adds for an http
 * one): a value for each name it lists, from `kept` when those were entered for exactly its
 * address. `undefined`, so the entry is withheld, when any is missing or `kept` is another
 * address's. The only rule that gives a value to a server.
 */
export const sharedValuesFor = (
  entry: SharedMcpServer,
  kept: SharedValues | undefined,
): Readonly<Record<string, string>> | undefined => {
  const values: Record<string, string> = {};
  for (const name of sharedValueNames(entry.server)) {
    const value = keptValue(entry.server, kept, name);
    if (value === undefined) return undefined;
    values[name] = value;
  }
  return values;
};

const keptValue = (
  server: SharedMcpTransport,
  kept: SharedValues | undefined,
  name: string,
): string | undefined => {
  if (kept === undefined || kept.for !== sharedAddress(server) || !Object.hasOwn(kept.values, name))
    return undefined;
  const value = kept.values[name];
  return value === undefined || sharedValueError(value) !== undefined ? undefined : value;
};

/** Whether `kept` holds a value `server` can be given for `name`. */
export const sharedValueKept = (
  server: SharedMcpTransport,
  kept: SharedValues | undefined,
  name: string,
): boolean => keptValue(server, kept, name) !== undefined;

/**
 * Why `value` can't be kept for a server, or `undefined`. A value is given as typed: one an agent
 * would fill in (`${…}`, `{env:…}`, `{file:…}`), or with a line break or a hidden character, would
 * run as something other than what the person entered.
 */
export const sharedValueError = (value: string): string | undefined =>
  value === ""
    ? "Enter a value."
    : value.length > MCP_PROPOSAL_LIMITS.value || HIDDEN.test(value)
      ? "The value is too long, or has a line break or a hidden character."
      : FILLED_IN_BY_AGENT.test(value)
        ? EXPANSION_REFUSED
        : undefined;

/** Why a session gets no stdio server that carries values; none when it may. */
export type ValuesWithheld = "opencode" | "folder-not-trusted";

/**
 * Why `session` gets no stdio server with values, decided here alone:
 *
 * - OpenCode starts every MCP server, LSP and formatter with its own whole environment, its
 *   config and so every server's values included, so a value (or a proxy token) would reach
 *   programs other than its server;
 * - unless the person said they trust the session's folder, a launcher (`npx`, `bunx`, `uvx`,
 *   `python -m`, `node <file>`) can run a program the folder ships in place of the confirmed one,
 *   and the value with it. A folder never asked about counts as not trusted.
 */
export const valuesWithheld = (
  session: Pick<SharedServerSession, "agent" | "valuesFolderTrusted">,
): ReadonlyArray<ValuesWithheld> => [
  ...(session.agent === "opencode" ? (["opencode"] as const) : []),
  ...(session.valuesFolderTrusted === true ? [] : (["folder-not-trusted"] as const)),
];
