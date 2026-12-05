import * as Schema from "effect/Schema";
import {
  MCP_TARGET_LABEL,
  McpServerConfig,
  type ConfiguredServer,
  type McpTarget,
} from "./connectors-config.ts";

export const MCP_SERVER_PROPOSE_TOOL = "mcp_server_propose";

/** The scopes a proposal may ask for: `user` (every project) or `project` (the repo's own file). */
export const McpProposalScope = Schema.Literals(["user", "project"]);
export type McpProposalScope = typeof McpProposalScope.Type;

/**
 * The agents a proposal may write to: those whose threads load their own config. Antigravity's
 * own config is changed from Settings only, as its Gram threads don't load it.
 */
export const McpProposeTarget = Schema.Literals(["claude", "codex"]);
export type McpProposeTarget = typeof McpProposeTarget.Type;

/** `mcp_server_propose`'s arguments. */
export const McpServerProposeInput = Schema.Struct({
  name: Schema.String,
  /** As Claude Code's `mcpServers` entry: `stdio` with `command`, or `http`/`sse` with `url`. */
  server: McpServerConfig,
  targets: Schema.NonEmptyArray(McpProposeTarget),
  /** `user` when absent. */
  scope: Schema.optionalKey(McpProposalScope),
  /** Replace a server of the same name; the card then shows both. */
  replace: Schema.optionalKey(Schema.Boolean),
  /** Why, in the agent's words; the card shows it. */
  reason: Schema.String.check(Schema.isMaxLength(500)),
});
export type McpServerProposeInput = typeof McpServerProposeInput.Type;

/** One name and value the card shows as they would be written: an env var or a header. */
export const McpProposalPair = Schema.Struct({ name: Schema.String, value: Schema.String });
export type McpProposalPair = typeof McpProposalPair.Type;

/** A server a target already has under the proposed name, as its config holds it, values masked. */
export const McpProposalExisting = Schema.Struct({
  transport: Schema.String,
  scope: Schema.String,
  url: Schema.optionalKey(Schema.String),
  commandLine: Schema.optionalKey(Schema.String),
  /** It has env or header values, which are never shown. */
  carriesValues: Schema.Boolean,
});
export type McpProposalExisting = typeof McpProposalExisting.Type;

export const McpProposalTarget = Schema.Struct({
  target: McpProposeTarget,
  /** "Claude Code", "Codex". */
  label: Schema.String,
  /** Where it is written, in words, with the file or command. */
  where: Schema.String,
  /** The server it replaces there. */
  replaces: Schema.optionalKey(McpProposalExisting),
});
export type McpProposalTarget = typeof McpProposalTarget.Type;

/** What a `mcp_server_propose` card carries as its input, for the web to show whole. */
export const McpServerProposalCard = Schema.Struct({
  name: Schema.String,
  action: Schema.Literals(["add", "replace"]),
  transport: Schema.Literals(["stdio", "http", "sse"]),
  /** Remote: the URL as written, and its host (in ASCII, so a look-alike name reads as itself). */
  url: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Array(McpProposalPair)),
  /** Stdio: the command and its arguments, and the same as one shell-quoted line. */
  command: Schema.optionalKey(Schema.String),
  args: Schema.optionalKey(Schema.Array(Schema.String)),
  commandLine: Schema.optionalKey(Schema.String),
  env: Schema.optionalKey(Schema.Array(McpProposalPair)),
  scope: McpProposalScope,
  /** The scope in words. */
  scopeText: Schema.String,
  targets: Schema.Array(McpProposalTarget),
  reason: Schema.String,
  /** What the user does after, such as signing in. */
  notes: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type McpServerProposalCard = typeof McpServerProposalCard.Type;

/** A checked proposal: what would be written, and where. */
export interface McpServerProposal {
  readonly name: string;
  readonly config: McpServerConfig;
  readonly targets: ReadonlyArray<McpProposeTarget>;
  readonly scope: McpProposalScope;
  readonly replace: boolean;
  readonly reason: string;
}

const whereFor = (
  target: McpProposeTarget,
  scope: McpProposalScope,
  name: string,
  folder: string,
) =>
  target === "codex"
    ? `Codex's config.toml, [mcp_servers.${name}]: every project, Gram's own Codex home included`
    : scope === "user"
      ? "Claude Code's user config (claude mcp add-json --scope user): every project"
      : `${folder.replace(/\/$/, "")}/.mcp.json (claude mcp add-json --scope project): this project, shared with whoever has the repo`;

/** A token the shell would read as one word, quoted only where it has to be. */
export const shellWord = (word: string): string =>
  word !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(word)
    ? word
    : `'${word.replaceAll("'", `'\\''`)}'`;

/** `command` and `args` as one line a shell would run the same. */
export const commandLineOf = (command: string, args: ReadonlyArray<string> = []): string =>
  [command, ...args].map(shellWord).join(" ");

/** `server` as the card shows one a target already has. */
export const existingOf = (server: ConfiguredServer): McpProposalExisting => ({
  transport: server.transport,
  scope: server.scope,
  ...(server.url === undefined ? {} : { url: server.url }),
  ...(server.command === undefined
    ? {}
    : { commandLine: commandLineOf(server.command, server.args) }),
  carriesValues: server.carriesValues,
});

const pairsOf = (values: Readonly<Record<string, string>> | undefined) =>
  Object.entries(values ?? {}).map(([key, value]) => ({ name: key, value }));

const signInNotes = (proposal: McpServerProposal): ReadonlyArray<string> => {
  if (proposal.config.type === "stdio") return [];
  const steps = proposal.targets.map((target) =>
    target === "claude"
      ? "in Claude Code, run /mcp and choose Authenticate"
      : `in Codex, run codex mcp login ${proposal.name}`,
  );
  return [`If the server asks you to sign in: ${steps.join("; ")}. Gram never sees the token.`];
};

/** The card for a checked `proposal`, written in `folder`, over what each target has now. */
export const mcpServerProposalCard = (
  proposal: McpServerProposal,
  folder: string,
  existing: Partial<Record<McpTarget, ConfiguredServer>>,
): McpServerProposalCard => {
  const { name, config, scope } = proposal;
  const targets = proposal.targets.map((target) => {
    const there = existing[target];
    return {
      target,
      label: MCP_TARGET_LABEL[target],
      where: whereFor(target, scope, name, folder),
      ...(there === undefined ? {} : { replaces: existingOf(there) }),
    };
  });
  const notes = signInNotes(proposal);
  return {
    name,
    action: targets.some((t) => t.replaces !== undefined) ? "replace" : "add",
    transport: config.type,
    ...(config.type === "stdio"
      ? {
          command: config.command,
          args: [...(config.args ?? [])],
          commandLine: commandLineOf(config.command, config.args),
          ...(Object.keys(config.env ?? {}).length === 0 ? {} : { env: pairsOf(config.env) }),
        }
      : {
          url: config.url,
          host: new URL(config.url).host,
          ...(Object.keys(config.headers ?? {}).length === 0
            ? {}
            : { headers: pairsOf(config.headers) }),
        }),
    scope,
    scopeText:
      scope === "user" ? "User: you, in every project" : "Project: this repository's .mcp.json",
    targets,
    reason: proposal.reason,
    ...(notes.length === 0 ? {} : { notes }),
  };
};

/** The card's one-line summary. */
export const mcpServerProposalSummary = (card: McpServerProposalCard): string => {
  const verb = card.action === "replace" ? "Replace" : "Add";
  const kind =
    card.transport === "stdio"
      ? "a program run on this machine"
      : `a remote server at ${card.host ?? ""}`;
  const to = card.targets.map((t) => t.label).join(" and ");
  return `${verb} the MCP server “${card.name}”, ${kind}, in ${to}.`;
};
