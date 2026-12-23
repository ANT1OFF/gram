import {
  commandWords,
  holdsSecrets,
  ownWords,
  runsLater,
  RUNS_LATER_WORDS,
} from "./command-words.ts";
import type { ApprovalRequest } from "./domain.ts";
import { revealHidden } from "./reveal.ts";

/** An approval as a person reads it first: what a yes does, with the request itself behind a press. */
export interface PlainApproval {
  /** The card's question: "Run this command?". */
  readonly asks: string;
  /** What it does, in one sentence told from the request and never from the agent's words. */
  readonly says: string;
  /** What to know before saying yes, a few words each, the most serious first. */
  readonly marks: readonly string[];
  /** What the sentence can't promise, or what is delicate about it. */
  readonly caution?: string;
  /** What the agent says of it, marked as its words. */
  readonly said?: string;
  /** What opens the whole request: "Show the full command". */
  readonly more: string;
}

type Request = Pick<ApprovalRequest, "toolName" | "displayName" | "input"> &
  Partial<Pick<ApprovalRequest, "title" | "description" | "warnings">>;
type Told = Pick<PlainApproval, "asks" | "says" | "marks"> & {
  readonly cautions?: readonly string[];
  readonly more?: string;
};

const CHANGES = "Makes changes";
const DELETES = "Deletes";
const INTERNET = "Uses the internet";
const UNSURE = "Not fully checked";
const READ_IT = "Read the full request before you approve.";
const READ_COMMAND = "Read the full command before you approve.";
const SECRETS = "It touches something that can hold passwords or keys.";
const OWN_SETTINGS = "It comes with settings of its own.";
const MOST_NAMED = 3;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;
const oneLine = (words: string) => words.replace(/\s+/g, " ").trim();
const spaced = (name: string) =>
  oneLine(name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " "));
const quoted = (words: string) => `“${words.replace(/[“”]/g, '"')}”`;
const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
const list = (parts: readonly string[]) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
const named = (whats: readonly string[]) => {
  const more = whats.length - MOST_NAMED;
  return list(more > 0 ? [...whats.slice(0, MOST_NAMED), `${more} more`] : whats);
};
const secrets = (words: string) => (holdsSecrets(words) ? [SECRETS] : []);

const KNOWN_BESIDE = new Set([
  "command",
  "description",
  "timeout",
  "run_in_background",
  "parsed",
  "cwd",
  "network",
  "dangerouslyDisableSandbox",
]);

const COMMAND_WORD = /^[\w./-]{1,20}$/;
const SHELL_SYNTAX = /[;&|<>`$(){}\\\n\r]/;
const PUSH = /^git push(?: -u| --set-upstream)? (\w[\w.-]{0,39}) (\w[\w./-]{0,59})$/;

/**
 * An approval's title for a shell command, from the command itself and never from the agent's own
 * words for it: "Push fix/flaky-retry?", "Run pnpm test?". One that chains, redirects or
 * substitutes gets no name of its own, as its first words would not say what it does.
 */
export const commandAsk = (command: string): string => {
  const line = command.trim();
  const [, remote, branch] = PUSH.exec(line) ?? [];
  if (branch !== undefined)
    return remote === "origin" ? `Push ${branch}?` : `Push ${branch} to ${remote}?`;
  const [first = "", second = ""] = line.split(/\s+/);
  if (SHELL_SYNTAX.test(line) || !COMMAND_WORD.test(first)) return "Run this command?";
  const verbed = COMMAND_WORD.test(second) && !second.startsWith("-");
  return `Run ${verbed ? `${first} ${second}` : first}?`;
};

/** The shell command an approval runs. An MCP tool's own `command` is only one of its arguments. */
export const shellCommandOf = ({
  toolName,
  input,
}: Pick<ApprovalRequest, "toolName" | "input">): string | undefined =>
  toolName.startsWith("mcp__") ? undefined : text(input["command"]);

/** How a command runs, where its own text doesn't tell: outside the sandbox, or with more settings. */
export const commandSettings = (input: ApprovalRequest["input"]): readonly string[] => [
  ...(input["dangerouslyDisableSandbox"] === true ? ["It runs outside the sandbox."] : []),
  ...(Object.keys(input).some((key) => input[key] !== undefined && !KNOWN_BESIDE.has(key))
    ? [OWN_SETTINGS]
    : []),
];

const commandTold = ({ input }: Request, command: string): Told => {
  const { says, marks, caution } = commandWords(command);
  const network = text(input["network"]);
  const settings = commandSettings(input);
  const own = settings.includes(OWN_SETTINGS);
  return {
    asks: commandAsk(command),
    says,
    marks:
      network === undefined || marks.includes(INTERNET) || marks.includes("Sends or publishes")
        ? marks
        : [...marks, INTERNET],
    cautions: [
      ...(network === undefined ? [] : [`It asks to reach ${network}.`]),
      ...settings,
      ...(caution === undefined ? [] : [caution]),
      ...(own && caution?.includes(READ_COMMAND) !== true ? [READ_COMMAND] : []),
    ],
    more: "Show the full command",
  };
};

const FILE_TOOLS: Readonly<Record<string, readonly [says: string, asks: string]>> = {
  write: ["Writes", "Write this file?"],
  edit: ["Changes", "Change this file?"],
  multiedit: ["Changes", "Change this file?"],
  notebookedit: ["Changes", "Change this file?"],
  read: ["Reads", "Read this file?"],
};

interface Patch {
  readonly path?: string | undefined;
  readonly deletes: boolean;
  readonly toldByPath: boolean;
}

const PATCHES = new Set<unknown>(["add", "update", "delete"]);
const patchesOf = (value: unknown): readonly Patch[] =>
  Array.isArray(value)
    ? value.map(
        (each: { path?: unknown; kind?: { type?: unknown; move_path?: unknown } } | null) => {
          const path = text(each?.path);
          const kind = each?.kind;
          return {
            path,
            deletes: kind?.type === "delete",
            toldByPath:
              path !== undefined &&
              (kind === undefined || PATCHES.has(kind.type)) &&
              (kind?.move_path === undefined || kind.move_path === null),
          };
        },
      )
    : [];

const plainPath = (path: string) => path.length <= 200 && !/[\n\r\t“”"]|[.,;:!?]\s/.test(path);
const ODD_NAME = "a file with an unusual name";

const fileTold = ({ toolName, input }: Request): Told | undefined => {
  const [says, asks] = FILE_TOOLS[toolName.toLowerCase().replaceAll("_", "")] ?? [];
  if (says === undefined || asks === undefined) return undefined;
  const patches = patchesOf(input["changes"]);
  const given = ["file_path", "notebook_path", "path"].filter((key) => input[key] !== undefined);
  const places = given.flatMap((key) => text(input[key]) ?? []);
  const own = [...new Set(places)];
  const patched = patches.flatMap((each) => each.path ?? []);
  const paths = [...new Set([...patched, ...own])];
  if (paths.length === 0)
    return { asks, says: `${says} files.`, marks: [UNSURE], cautions: [READ_IT] };
  const gone = patches.flatMap((each) => (each.deletes && each.path ? [each.path] : []));
  const kept = paths.filter((each) => !gone.includes(each));
  const unsure =
    (patches.length > 0 ? own.some((path) => !patched.includes(path)) : own.length > 1) ||
    places.length < given.length ||
    patches.some((each) => !each.toldByPath) ||
    !paths.every(plainPath);
  const names = (some: readonly string[]) =>
    named(some.map((path) => (plainPath(path) ? path : ODD_NAME)));
  const acts = [
    ...(gone.length > 0 ? [`Deletes ${names(gone)}`] : []),
    ...(kept.length > 0 ? [`${gone.length > 0 ? says.toLowerCase() : says} ${names(kept)}`] : []),
  ];
  const mark = gone.length > 0 ? [DELETES] : says === "Reads" ? [] : [CHANGES];
  return {
    asks:
      paths.length > 1
        ? `${says === "Reads" ? "Read" : "Change"} these files?`
        : gone.length > 0
          ? "Delete this file?"
          : asks,
    says: `${acts.join(", and ")}.`,
    marks: unsure ? [...mark, UNSURE] : mark,
    cautions: [
      ...secrets(paths.join(" ")),
      ...(says !== "Reads" && runsLater(paths.join(" ")) ? [RUNS_LATER_WORDS] : []),
      ...(unsure || paths.length > MOST_NAMED ? [READ_IT] : []),
    ],
  };
};

const KNOWN_PAGE = new Set(["url", "prompt", "description", "format", "timeout"]);
const LONG_PATH = 100;

const connectionTold = ({ input }: Request): Told | undefined => {
  const network = text(input["network"]);
  return network === undefined
    ? undefined
    : {
        asks: "Allow this connection?",
        says: `Lets a command reach ${network}.`,
        marks: [UNSURE, INTERNET],
        cautions: [`The command itself isn’t shown. ${READ_IT}`],
      };
};

const webTold = ({ toolName, input }: Request): Told | undefined => {
  const tool = toolName.toLowerCase().replaceAll("_", "");
  if (tool === "websearch") {
    const query = text(input["query"]);
    return query === undefined
      ? undefined
      : {
          asks: "Search the web?",
          says: `Searches the web for ${quoted(oneLine(query))}.`,
          marks: [INTERNET],
        };
  }
  if (tool !== "webfetch" && tool !== "fetch") return undefined;
  const address = text(input["url"]);
  if (address === undefined || !URL.canParse(address)) return undefined;
  const { host, username, search, pathname } = new URL(address);
  if (host === "") return undefined;
  const more = Object.keys(input).some((key) => input[key] !== undefined && !KNOWN_PAGE.has(key));
  const cautions = [
    ...(more ? ["It comes with settings of its own."] : []),
    ...(username !== "" || search !== "" || pathname.length > LONG_PATH
      ? ["Its address carries details of its own."]
      : []),
  ];
  return {
    asks: "Open this page?",
    says: `Opens a page at ${host}.`,
    marks: more ? [UNSURE, INTERNET] : [INTERNET],
    cautions: cautions.length > 0 ? [...cautions, READ_IT] : [],
  };
};

const MCP_PREFIX = "mcp__";

const mcpTool = (name: string): { server?: string; tool?: string } => {
  const split = name.indexOf("__", MCP_PREFIX.length + 1);
  return !name.startsWith(MCP_PREFIX) || split === -1 || split + 2 === name.length
    ? {}
    : { server: name.slice(MCP_PREFIX.length, split), tool: name.slice(split + 2) };
};

const otherTold = ({ toolName, displayName, title }: Request): Told => {
  const { server, tool } = mcpTool(toolName);
  return {
    asks: title ?? "Allow this?",
    says:
      title !== undefined
        ? title
        : toolName === "permissions"
          ? "Asks for more permissions."
          : server !== undefined && tool !== undefined
            ? `Uses “${spaced(tool)}” in ${capital(spaced(server))}.`
            : `Uses “${spaced(displayName)}”.`,
    marks: [UNSURE],
    cautions: [`What it does can’t be told from here. ${READ_IT}`],
  };
};

/** `request` in plain words. What it can't tell for certain, it says so. */
export const plainApproval = (request: Request): PlainApproval => {
  const { toolName, input } = request;
  const command = /powershell/i.test(toolName) ? undefined : shellCommandOf(request);
  const told =
    command === undefined
      ? (fileTold(request) ??
        webTold(request) ??
        (toolName.startsWith("mcp__") ? undefined : connectionTold(request)) ??
        otherTold(request))
      : commandTold(request, command);
  const description = text(request.description) ?? text(input["description"]);
  const said = command === undefined ? description : ownWords(description, command);
  const cautions = [...(request.warnings ?? []), ...(told.cautions ?? [])];
  return {
    asks: revealHidden(told.asks),
    says: revealHidden(told.says),
    marks: told.marks,
    ...(cautions.length > 0 && { caution: revealHidden(cautions.join(" ")) }),
    ...(said !== undefined && {
      said: `The agent says: ${quoted(revealHidden(said.trim()))}`,
    }),
    more: told.more ?? "Show the full request",
  };
};
