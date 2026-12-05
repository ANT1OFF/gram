import {
  checkSharedServers,
  MASKED_VALUE,
  MCP_CONFIG_LOADED_BY_THREADS,
  sameSharedServer,
  type AgentConfiguredServers,
  type AgentKind,
  type ConfiguredServer,
  type SharedMcpServer,
  type SharedMcpTransport,
} from "@gram/contracts";

import { agentLabel } from "@/agents/agent-display";
import type { McpDraft } from "@/panels/mcp-config";

/** The query the shared list is kept under. */
export const SHARED_KEY = ["connectors-shared"] as const;

/** Every agent Gram runs, in the order Settings names them. */
export const SHARED_AGENTS: ReadonlyArray<AgentKind> = [
  "claude",
  "codex",
  "antigravity",
  "grok",
  "opencode",
];

/** What a paste reads as: the server to add, or why it can't be one. */
export type Pasted =
  | { readonly server: SharedMcpServer; readonly host?: string }
  | { readonly error: string };

const FILLER = new Set(["mcp", "sse", "api", "v1", "v2", "www", "server", "servers"]);
const RUNNERS: Readonly<Record<string, ReadonlyArray<string>>> = {
  npx: [],
  bunx: [],
  uvx: [],
  pnpm: ["dlx"],
  pipx: ["run"],
  uv: ["tool", "run"],
};

/** `text` as a shell would split it into words, quotes kept together. */
export const shellWords = (text: string): ReadonlyArray<string> => {
  const words: Array<string> = [];
  let word = "";
  let quote: string | undefined;
  let started = false;
  for (const char of text.trim()) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started || word !== "") words.push(word);
      word = "";
      started = false;
    } else word += char;
  }
  if (started || word !== "") words.push(word);
  return words;
};

const tidy = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/^@[^/]+\//, "")
    .replace(/@[^@]*$/, "")
    .replace(/\.(js|py|exe)$/, "")
    .replace(/^(mcp-server-|server-|mcp-)/, "")
    .replace(/(-mcp-server|-mcp|-server)$/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

const nameFromUrl = (url: URL): string => {
  const segment = url.pathname
    .split("/")
    .map((part) => tidy(decodeURIComponent(part)))
    .filter((part) => part !== "" && !FILLER.has(part))
    .at(-1);
  if (segment !== undefined) return segment;
  const labels = url.hostname.split(".").filter((label) => !FILLER.has(label));
  return tidy(labels.length > 1 ? labels.slice(0, -1).join("-") : (labels[0] ?? "server"));
};

const nameFromCommand = (words: ReadonlyArray<string>): string => {
  const [command = "", ...rest] = words;
  const base = command.split(/[\\/]/).at(-1) ?? command;
  const skip = RUNNERS[base];
  if (skip !== undefined) {
    const after = rest.filter((word, i) => !(i < skip.length && word === skip[i]));
    const target = after.find((word) => !word.startsWith("-"));
    if (target !== undefined) return tidy(target.split(/[\\/]/).at(-1) ?? target);
  }
  return tidy(base);
};

const uniqueName = (name: string, taken: ReadonlyArray<string>): string => {
  const base = name === "" ? "server" : name.startsWith("gram") ? `my-${name}` : name;
  const used = new Set(taken.map((each) => each.toLowerCase()));
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
};

/**
 * What a pasted URL or command adds, named from it, or why it can't be added: checked as the server
 * checks the list (`checkSharedServers`), so a key in it, plain http off this machine or a relative
 * program is refused before anything is sent. `undefined` for nothing pasted.
 */
export const readPaste = (
  text: string,
  list: ReadonlyArray<SharedMcpServer>,
  name?: string,
): Pasted | undefined => {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  let server: SharedMcpTransport;
  let guessed: string;
  let host: string | undefined;
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return { error: "That isn't a URL." };
    }
    server = { type: "http", url: trimmed };
    guessed = nameFromUrl(url);
    host = url.host;
  } else {
    const words = shellWords(trimmed);
    const [command = "", ...args] = words;
    server = { type: "stdio", command, ...(args.length === 0 ? {} : { args }) };
    guessed = nameFromCommand(words);
  }
  const entry: SharedMcpServer = {
    name:
      name ??
      uniqueName(
        guessed,
        list.map((each) => each.name),
      ),
    server,
  };
  const checked = checkAddition(entry, list);
  if ("error" in checked) return checked;
  return { server: checked.server, ...(host === undefined ? {} : { host }) };
};

/**
 * `entry` checked as the server checks it for adding to `list`, on its own: a problem already in
 * `list`, such as two servers of one name, isn't blamed on it.
 */
export const checkAddition = (
  entry: SharedMcpServer,
  list: ReadonlyArray<SharedMcpServer>,
): { readonly server: SharedMcpServer } | { readonly error: string } => {
  const checked = checkSharedServers([entry]);
  if (!checked.ok) {
    const [error = ""] = checked.errors;
    return {
      error: error.startsWith(`${entry.name}: `) ? error.slice(entry.name.length + 2) : error,
    };
  }
  const server = checked.servers[0]!;
  return list.some((each) => each.name.toLowerCase() === server.name.toLowerCase())
    ? { error: `You already have a server named ${server.name}.` }
    : { server };
};

/** Which agents get `server`, in words: "Every agent", "All but Codex", "Antigravity", "Off". */
export const agentsText = (server: SharedMcpServer): string => {
  const on = SHARED_AGENTS.filter(
    (agent) => server.off !== true && !(server.offFor ?? []).includes(agent),
  );
  if (on.length === 0) return "Off";
  if (on.length === SHARED_AGENTS.length) return "Every agent";
  const off = SHARED_AGENTS.filter((agent) => !on.includes(agent));
  if (off.length === 1) return `All but ${agentLabel(off[0]!)}`;
  return on.map(agentLabel).join(", ");
};

/** `server` with `agent` switched on or off; every agent off is the server off. */
export const withAgent = (
  server: SharedMcpServer,
  agent: AgentKind | "all",
  on: boolean,
): SharedMcpServer => {
  const { off: _off, offFor: _offFor, ...rest } = server;
  const current = server.off === true ? [...SHARED_AGENTS] : [...(server.offFor ?? [])];
  const offFor =
    agent === "all"
      ? on
        ? []
        : [...SHARED_AGENTS]
      : on
        ? current.filter((each) => each !== agent)
        : [...new Set([...current, agent])];
  if (offFor.length >= SHARED_AGENTS.length) return { ...rest, off: true };
  return offFor.length === 0 ? rest : { ...rest, offFor };
};

/** A piece of a definition as shown: text as written, or one character marked for a closer look. */
export type Piece = { readonly text: string } | { readonly mark: string };

export type Spelled = ReadonlyArray<Piece>;

const PLAIN = /^[\x20-\x7e]$/u;
const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;
const SCRIPTS = [
  "Latin",
  "Cyrillic",
  "Greek",
  "Armenian",
  "Georgian",
  "Cherokee",
  "Hebrew",
  "Arabic",
].map((script) => [script, new RegExp(`\\p{Script=${script}}`, "u")] as const);

const markOf = (char: string): string => {
  const point = `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
  const script = SCRIPTS.find(([, pattern]) => pattern.test(char))?.[0];
  return script === undefined ? point : `${point} ${script}`;
};

/**
 * `text` as pieces: printable ASCII as it is, every other character marked with its code point and
 * script, so a look-alike letter, a hidden character or literal `\u{…}` text can't pass for another.
 */
export const spell = (text: string): Spelled => {
  const pieces: Array<Piece> = [];
  let plain = "";
  for (const char of text) {
    if (PLAIN.test(char)) {
      plain += char;
      continue;
    }
    if (plain !== "") pieces.push({ text: plain });
    plain = "";
    pieces.push({ mark: markOf(char) });
  }
  if (plain !== "") pieces.push({ text: plain });
  return pieces;
};

const shellQuoted = (word: string): string =>
  word !== "" && SHELL_SAFE.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * Where `server` runs or is reached, exactly: a command as a shell reads it, each word quoted where
 * it has to be, so where its arguments split shows; every character outside printable ASCII marked.
 */
export const whereSpelled = (server: SharedMcpServer): Spelled =>
  spell(
    server.server.type === "http"
      ? server.server.url
      : [server.server.command, ...(server.server.args ?? [])].map(shellQuoted).join(" "),
  );

/** `pieces` as one string no other pieces give: a mark can't be written as text. */
export const spelledKey = (pieces: Spelled): string =>
  pieces.map((piece) => ("text" in piece ? piece.text : `\u0000${piece.mark}\u0000`)).join("");

/** Whether `pieces` marks a character. */
export const hasMarks = (pieces: Spelled): boolean => pieces.some((piece) => "mark" in piece);

const inOrder = (agents: ReadonlyArray<AgentKind>) =>
  agents.toSorted((a, b) => SHARED_AGENTS.indexOf(a) - SHARED_AGENTS.indexOf(b));

/**
 * `agentsText`, with `off` and `offFor` spelled out when they are written in a way this page never
 * writes them (both at once, an agent twice, every agent named), so no two of them read alike.
 */
export const agentsExact = (server: SharedMcpServer): string => {
  const offFor = server.offFor ?? [];
  const plain =
    server.off === true
      ? offFor.length === 0
      : new Set(offFor).size === offFor.length && offFor.length < SHARED_AGENTS.length;
  if (plain) return agentsText(server);
  const written = [
    ...(server.off === true ? ["off"] : []),
    ...(offFor.length === 0 ? [] : [`off for ${inOrder(offFor).map(agentLabel).join(", ")}`]),
  ].join(", ");
  return `${agentsText(server)} (written as ${written})`;
};

const valuesText = (each: SharedMcpServer): string => {
  const names =
    each.server.type === "stdio"
      ? [...new Set(each.server.env ?? [])]
      : [...new Set((each.server.headers ?? []).map((name) => name.toLowerCase()))];
  const listed = names.toSorted().join(", ");
  const signsIn = each.server.type === "http" && each.server.oauth === true;
  if (signsIn)
    return names.length === 0
      ? "Reached through Gram, which signs in to it"
      : `Reached through Gram, which signs in to it and adds ${listed} from its key store`;
  return names.length === 0
    ? "Gets no values from Gram"
    : each.server.type === "stdio"
      ? `Gets ${listed} from Gram's key store`
      : `Reached through Gram, which adds ${listed} from its key store`;
};

const definitionParts = (each: SharedMcpServer) => ({
  name: [{ text: `Named ${each.name}` }],
  where: [{ text: `${each.server.type === "http" ? "Reaches" : "Runs"} ` }, ...whereSpelled(each)],
  agents: [{ text: `Agents: ${agentsExact(each)}` }],
  values: [{ text: valuesText(each) }],
});

const namesValues = (each: SharedMcpServer): boolean =>
  (each.server.type === "http" && each.server.oauth === true) ||
  (each.server.type === "stdio" ? (each.server.env ?? []) : (each.server.headers ?? [])).length > 0;

/** One part of a definition: as it is stored, and as it was confirmed when that differs. */
export interface DefinitionLine {
  readonly now: Spelled;
  readonly was?: Spelled;
}

/**
 * Every part of `server` a confirmation covers (its name, what it runs or reaches, which agents get
 * it, the values Gram gives it), each with what `confirmedAs` held when that part differs. Two
 * definitions that differ read differently on at least one line.
 */
export const definitionLines = (
  server: SharedMcpServer,
  confirmedAs?: SharedMcpServer,
): ReadonlyArray<DefinitionLine> => {
  const now = definitionParts(server);
  const was = confirmedAs === undefined ? undefined : definitionParts(confirmedAs);
  const line = (key: keyof ReturnType<typeof definitionParts>): DefinitionLine =>
    was === undefined || spelledKey(was[key]) === spelledKey(now[key])
      ? { now: now[key] }
      : { now: now[key], was: was[key] };
  return [
    ...(was !== undefined && spelledKey(was.name) !== spelledKey(now.name) ? [line("name")] : []),
    line("where"),
    line("agents"),
    ...(namesValues(server) ||
    (was !== undefined && spelledKey(was.values) !== spelledKey(now.values))
      ? [line("values")]
      : []),
  ];
};

/**
 * Why `server`, stored past Gram, can't be confirmed as it stands: the checks a save runs refuse it,
 * or would write it otherwise (a URL's host in lower case, an agent named twice), and a confirmation
 * is only of a definition kept exactly. `undefined` when it can be.
 */
export const whyNotConfirmable = (server: SharedMcpServer): string | undefined => {
  const checked = checkAddition(server, []);
  if ("error" in checked) return checked.error;
  return sameSharedServer(checked.server, server)
    ? undefined
    : "Gram's checks would write it differently, so it can't be confirmed as it is.";
};

/** What else the row says: an agent's own server of that name, the workspaces that leave it out. */
export const rowNotes = (
  server: SharedMcpServer,
  agents: ReadonlyArray<AgentConfiguredServers>,
  leftOutIn: ReadonlyArray<string> = [],
): ReadonlyArray<string> => {
  const own = agents
    .filter(
      (agent) =>
        MCP_CONFIG_LOADED_BY_THREADS[agent.target] &&
        agent.servers.some((each) => each.name === server.name),
    )
    .map((agent) => agentLabel(agent.target));
  return [
    ...(own.length === 0
      ? []
      : [`${own.join(" and ")} ${own.length === 1 ? "uses its" : "use their"} own`]),
    ...(leftOutIn.length === 0
      ? []
      : [
          leftOutIn.length <= 2
            ? `left out in ${leftOutIn.join(" and ")}`
            : `left out in ${leftOutIn.length} workspaces`,
        ]),
  ];
};

/**
 * `server` from an agent's own config as a shared one, when it can be: a plain remote or program
 * with no header or env values, which Gram can't copy. `undefined` otherwise.
 */
export const shareable = (server: ConfiguredServer): SharedMcpServer | undefined => {
  if (
    server.carriesValues ||
    server.disabled === true ||
    server.scope === "claudeai" ||
    (server.url ?? "").includes(MASKED_VALUE)
  )
    return undefined;
  if (server.transport === "http" && server.url !== undefined)
    return { name: server.name, server: { type: "http", url: server.url } };
  if (server.transport === "stdio" && server.command !== undefined && server.cwd === undefined)
    return {
      name: server.name,
      server: {
        type: "stdio",
        command: server.command,
        ...(server.args === undefined || server.args.length === 0
          ? {}
          : { args: [...server.args] }),
      },
    };
  return undefined;
};

/** A paste the list can't hold, as the per-agent form starts from it. */
export const draftFromPaste = (text: string): Partial<McpDraft> => {
  const trimmed = text.trim();
  if (/^https?:\/\//i.test(trimmed)) return { transport: "http", url: trimmed };
  const [command = "", ...args] = shellWords(trimmed);
  return { transport: "stdio", command, args: args.join("\n") };
};
