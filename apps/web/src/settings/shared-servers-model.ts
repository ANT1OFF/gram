import {
  checkSharedServers,
  MASKED_VALUE,
  type AgentConfiguredServers,
  type AgentKind,
  type ConfiguredServer,
  type SharedMcpServer,
  type SharedMcpTransport,
} from "@gram/contracts";

import { agentLabel } from "@/agents/agent-display";
import type { McpDraft } from "@/panels/mcp-config";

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
  const checked = checkSharedServers([...list, entry]);
  if (!checked.ok) return { error: errorAbout(checked.errors, entry.name) };
  return { server: checked.servers.at(-1)!, ...(host === undefined ? {} : { host }) };
};

const errorAbout = (errors: ReadonlyArray<string>, name: string): string => {
  const own = errors.find((error) => error.startsWith(`${name}`)) ?? errors[0] ?? "";
  return own.startsWith(`${name}: `) ? own.slice(name.length + 2) : own;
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

/** Where `server` runs or is reached, as one line. */
export const whereText = (server: SharedMcpServer): string =>
  server.server.type === "http"
    ? server.server.url
    : [server.server.command, ...(server.server.args ?? [])].join(" ");

/** What else the row says: an agent's own server of that name, the workspaces that leave it out. */
export const rowNotes = (
  server: SharedMcpServer,
  agents: ReadonlyArray<AgentConfiguredServers>,
  leftOutIn: ReadonlyArray<string> = [],
): ReadonlyArray<string> => {
  const own = agents
    .filter((agent) => agent.servers.some((each) => each.name === server.name))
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
