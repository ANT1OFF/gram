import type { ApprovalScope, PermissionMode } from "@gram/contracts";
import { APP_TOOLS_SERVER_NAME, MAIN_AGENT_APP_TOOLS } from "../app-tools.ts";
import type { OutwardGate } from "../host.ts";
import { gateAsks, mayGrantOutward, outwardKind } from "../outward.ts";
import { REMOTE_COMMAND } from "../outward-log.ts";
import type {
  OpenCodePermission,
  OpenCodePermissionRule,
  OpenCodeSavedPermission,
} from "./protocol.ts";

const rule = (
  action: string,
  effect: OpenCodePermissionRule["effect"],
  resource = "*",
): OpenCodePermissionRule => ({ action, resource, effect });

const UNASKED = ["read", "glob", "grep", "skill", "websearch", "subagent"];
const ACTS = ["edit", "write", "shell", "webfetch", "external_directory"];

const BUILT_IN: ReadonlySet<string> = new Set([
  ...UNASKED,
  ...ACTS,
  "execute",
  "question",
  "todowrite",
  "patch",
  "lsp",
  "doom_loop",
]);

const TOOLS_REACHING_PAST_THE_THREAD = ["automation_*", "opencode_*"];

/**
 * The permission rules for a Gram mode, which the session holds and OpenCode's own `deny`
 * policies still outrank: the last matching rule wins, and no match asks. OpenCode runs no
 * sandbox, so only `bypassPermissions` runs commands unasked: `auto` asks as `default` does, and
 * `dontAsk` refuses whatever isn't a read, as Claude Code's does with nothing allowed beforehand.
 * `plan` reads and proposes; it can't edit, write or run anything. A subagent may be started in
 * every mode: OpenCode gives its session its parent's rules, so it is offered and asks the same.
 * OpenCode's own tools for scheduling work and driving its other sessions are always denied: it runs
 * them unasked whatever the rules say of `*`, and what they start would run outside the thread.
 */
export const rulesFor = (mode: PermissionMode): ReadonlyArray<OpenCodePermissionRule> => {
  const unasked = [
    rule("*", mode === "dontAsk" ? "deny" : mode === "bypassPermissions" ? "allow" : "ask"),
    ...UNASKED.map((action) => rule(action, "allow")),
  ];
  switch (mode) {
    case "bypassPermissions":
      return [...unasked, ...ACTS.map((action) => rule(action, "allow"))];
    case "dontAsk":
      return [...unasked, ...ACTS.map((action) => rule(action, "deny"))];
    case "plan":
      return [
        ...unasked,
        ...["edit", "write", "shell"].map((action) => rule(action, "deny")),
        rule("webfetch", "ask"),
        rule("external_directory", "ask"),
      ];
    case "acceptEdits":
      return [
        ...unasked,
        rule("edit", "allow"),
        rule("write", "allow"),
        ...["shell", "webfetch", "external_directory"].map((action) => rule(action, "ask")),
      ];
    case "auto":
    case "default":
      return [...unasked, ...ACTS.map((action) => rule(action, "ask"))];
  }
};

/** What a session asks about whatever its mode, and why the adapter has to see every such call. */
export interface OpenCodeGate {
  readonly outward?: OutwardGate | undefined;
  /** Ask before every call to an MCP server that isn't Gram's own. */
  readonly connectors?: boolean | undefined;
  /** The session keeps an outward log, so each command is seen before it runs. */
  readonly logs?: boolean | undefined;
}

/** Whether the gate asks a person, so nothing saved may answer for them. */
export const asksPerson = (gate: OpenCodeGate): boolean =>
  gate.outward !== undefined || gate.connectors === true;

/** Whether the adapter has to see every command before it runs. */
export const seesEveryAct = (gate: OpenCodeGate): boolean => asksPerson(gate) || gate.logs === true;

export interface OpenCodeRules {
  readonly mode: PermissionMode;
  readonly gate: OpenCodeGate;
  /** Only read, search and answer (`OpenSessionOptions.readOnly`). */
  readonly readOnly?: boolean | undefined;
  /** The `question` tool is offered. */
  readonly asks?: boolean | undefined;
  /** Gram's app tools are served to the session. */
  readonly appTools?: boolean | undefined;
  /** Folders beyond the session's own it may use. */
  readonly folders?: ReadonlyArray<string> | undefined;
}

const READ_ONLY: ReadonlyArray<OpenCodePermissionRule> = [
  rule("*", "deny"),
  ...["read", "glob", "grep"].map((action) => rule(action, "allow")),
  rule("external_directory", "deny"),
  ...TOOLS_REACHING_PAST_THE_THREAD.map((action) => rule(action, "deny")),
];

const effectIn = (
  rules: ReadonlyArray<OpenCodePermissionRule>,
  action: string,
): OpenCodePermissionRule["effect"] =>
  rules.findLast((each) => each.action === action || each.action === "*")?.effect ?? "ask";

/**
 * The rules a session holds: its mode's, with shell commands and everything the mode doesn't name
 * asking where they would run unasked while a gate or a log needs to see them, so that the adapter
 * answers each one itself (`verdictOn`).
 */
export const sessionRules = (session: OpenCodeRules): ReadonlyArray<OpenCodePermissionRule> => {
  if (session.readOnly === true) return READ_ONLY;
  const base = rulesFor(session.mode);
  const held = seesEveryAct(session.gate)
    ? base.map((each) =>
        each.effect === "allow" && (each.action === "shell" || each.action === "*")
          ? rule(each.action, "ask")
          : each,
      )
    : base;
  const outside = effectIn(base, "external_directory");
  return [
    ...held,
    ...(outside === "ask"
      ? (session.folders ?? []).flatMap((folder) =>
          [folder, `${folder}/*`].map((path) => rule("external_directory", "allow", path)),
        )
      : []),
    rule("question", session.asks === true && session.mode !== "dontAsk" ? "allow" : "deny"),
    ...(session.appTools === true ? [rule(`${APP_TOOLS_SERVER_NAME}_*`, "ask")] : []),
    ...TOOLS_REACHING_PAST_THE_THREAD.map((action) => rule(action, "deny")),
  ];
};

/** An MCP server's tool, as OpenCode's one name for both says it. */
export interface OpenCodeConnectorTool {
  /** The server as OpenCode spells it in a tool's name. */
  readonly server: string;
  readonly tool: string;
  /** Gram's own app tools. */
  readonly own: boolean;
  /** No server of the session's fits, so the split is a guess. */
  readonly guessed?: true;
}

const spelled = (server: string): string => server.replaceAll(/[^A-Za-z0-9_-]/g, "_");

/**
 * The MCP tool `action` names, or `undefined` for one of OpenCode's own. OpenCode joins the server
 * and the tool with `_`, which either may hold, so the longest of the session's `servers` that fits
 * is the one meant. An action that is neither a server's nor OpenCode's own counts as a connector's,
 * so a gate asks about it.
 */
export const connectorTool = (
  action: string,
  servers: ReadonlyArray<string>,
  appTools: boolean,
): OpenCodeConnectorTool | undefined => {
  const server = servers
    .map(spelled)
    .filter((name) => action.startsWith(`${name}_`))
    .toSorted((a, b) => b.length - a.length)[0];
  if (server !== undefined)
    return {
      server,
      tool: action.slice(server.length + 1),
      own: appTools && server === APP_TOOLS_SERVER_NAME,
    };
  if (BUILT_IN.has(action)) return undefined;
  const cut = action.indexOf("_");
  return cut <= 0
    ? { server: action, tool: action, own: false, guessed: true }
    : { server: action.slice(0, cut), tool: action.slice(cut + 1), own: false, guessed: true };
};

/** The name Gram knows an MCP tool by, whichever agent calls it. */
export const connectorToolName = ({ server, tool }: OpenCodeConnectorTool): string =>
  `mcp__${server}__${tool}`;

/** What the adapter does with a request: answers it, or shows a card offering `scopes`. */
export type Verdict =
  | { readonly kind: "allow" }
  | { readonly kind: "refuse"; readonly message: string }
  | { readonly kind: "ask"; readonly scopes: ReadonlyArray<ApprovalScope> };

const ALLOW: Verdict = { kind: "allow" };
const ONCE: Verdict = { kind: "ask", scopes: ["once"] };

export interface VerdictInput {
  readonly permission: Pick<OpenCodePermission, "action" | "resources" | "save">;
  readonly mode: PermissionMode;
  readonly gate: OpenCodeGate;
  /** The MCP tool the request is for (`connectorTool`). */
  readonly connector: OpenCodeConnectorTool | undefined;
  /** A subagent's request. */
  readonly helper: boolean;
  /** The user allowed this for the rest of the session. */
  readonly granted: boolean;
}

/**
 * What to do with one permission request. A gate's own asks come first and are answered one at a
 * time. A connector may act outside too, so an outward gate alone asks about each of its tools once
 * a session; then what the mode would have run unasked runs, and so does what the user already allowed.
 */
export const verdictOn = (input: VerdictInput): Verdict => {
  const { permission, mode, gate, connector } = input;
  if (connector?.own === true)
    return input.helper && MAIN_AGENT_APP_TOOLS.has(connector.tool)
      ? { kind: "refuse", message: `Only the main agent may call ${connector.tool}.` }
      : ALLOW;
  if (connector !== undefined && gate.connectors === true) return ONCE;
  if (
    permission.action === "shell" &&
    gate.outward !== undefined &&
    (permission.resources.length === 0 ||
      permission.resources.some((command) => gateAsks(gate.outward, outwardKind(command))))
  )
    return ONCE;
  const effect = effectIn(
    rulesFor(mode),
    connector === undefined ? permission.action : connectorToolName(connector),
  );
  if (effect === "deny")
    return { kind: "refuse", message: "This thread's mode doesn't allow that." };
  if (input.granted) return ALLOW;
  if (connector !== undefined && gate.outward !== undefined)
    return { kind: "ask", scopes: ["once", "session"] };
  if (effect === "allow") return ALLOW;
  return {
    kind: "ask",
    scopes: asksPerson(gate) ? ["once", "session"] : ["once", "session", "always"],
  };
};

/** What a "for this session" answer covers: the patterns OpenCode would save, or the act itself. */
export const grantsOf = (
  permission: Pick<OpenCodePermission, "action" | "resources" | "save">,
): ReadonlyArray<string> => {
  const save = permission.save ?? [];
  return (save.length > 0 ? save : permission.resources).map(
    (pattern) => `${permission.action}\0${pattern}`,
  );
};

/**
 * Whose saved "always" answer could let something the gate asks about, or the log has to see, run
 * without a request: the user's, or one for Gram's own tools, which Gram answers for itself.
 * `undefined` when it lets nothing past.
 */
export const savedPastGate = (
  saved: Pick<OpenCodeSavedPermission, "action" | "resource">,
  gate: OpenCodeGate,
  servers: ReadonlyArray<string>,
  appTools: boolean,
): "user" | "gram" | undefined => {
  if (!seesEveryAct(gate)) return undefined;
  if (/[*?]/.test(saved.action)) return "user";
  if (saved.action === "shell")
    return ((gate.outward !== undefined || gate.logs === true) &&
      mayGrantOutward(saved.resource)) ||
      (gate.logs === true && REMOTE_COMMAND.test(saved.resource))
      ? "user"
      : undefined;
  const connector = connectorTool(saved.action, servers, appTools);
  if (connector?.own === true) return "gram";
  return connector !== undefined && asksPerson(gate) ? "user" : undefined;
};
