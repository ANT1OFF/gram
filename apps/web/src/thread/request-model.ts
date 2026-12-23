import {
  LIMIT_PAUSE_TOOL,
  LimitPauseInput,
  MCP_SERVER_PROPOSE_TOOL,
  McpServerProposalCard,
  SETTINGS_PROPOSE_TOOL,
  SettingsProposalCard,
  WORKSPACE_CREATE_TOOL,
  WORKSPACE_UPDATE_TOOL,
  WorkspaceProposalCard,
  approvalHidesText,
  fieldsOf,
  revealHidden,
  revealValue,
  type ApprovalRequest,
  type PermissionBehavior,
  type PermissionUpdateDestination,
} from "@gram/contracts";
import * as Schema from "effect/Schema";

import { limitShareText, resetText } from "@/usage/limit-format";

export { approvalSubject } from "@gram/contracts";

/** The pause ask's words, in the viewer's own time. */
export interface LimitPauseAsk {
  /** "Claude is at 90% of its 5-hour limit". */
  readonly lead: string;
  /** "Pause new workers until it resets at 18:00? Running ones finish." */
  readonly description: string;
  /** Deny: "Pause until 18:00". */
  readonly pause: string;
  /** Allow. */
  readonly keep: string;
}

const decodePause = Schema.decodeUnknownOption(LimitPauseInput);

/**
 * The card a spawn raises at the workspace's limit threshold (`LIMIT_PAUSE_TOOL`), worded with the
 * reset on the viewer's 24-hour clock: Deny pauses new workers until then, Allow keeps going.
 * `undefined` for any other approval.
 */
export const limitPauseAsk = (
  request: ApprovalRequest,
  now = Date.now(),
  intl: { readonly locale?: string; readonly timeZone?: string } = {},
): LimitPauseAsk | undefined => {
  if (request.toolName !== LIMIT_PAUSE_TOOL) return undefined;
  const input = decodePause(request.input);
  if (input._tag === "None") return undefined;
  const { agent, window, usedPct, resetsAt } = input.value;
  const reset = resetsAt === undefined ? undefined : resetText(resetsAt, now, intl);
  return {
    lead: limitShareText({ agent, usedPct, window }),
    description: `Pause new workers until it resets${reset === undefined ? "" : ` at ${reset}`}? Running ones finish.`,
    pause: reset === undefined ? "Pause new workers" : `Pause until ${reset}`,
    keep: "Keep going",
  };
};

const APP_TOOL_PREFIX = "mcp__gram__";

const decodeSettings = Schema.decodeUnknownOption(SettingsProposalCard);

/**
 * A `settings_propose` card's change set, each row a setting before → after, or `undefined` for
 * any other approval. A card that doesn't decode reads as any other app tool's.
 */
export const settingsProposal = (request: ApprovalRequest): SettingsProposalCard | undefined => {
  if (request.toolName !== `${APP_TOOL_PREFIX}${SETTINGS_PROPOSE_TOOL}`) return undefined;
  const card = decodeSettings(request.input);
  return card._tag === "None" ? undefined : card.value;
};

const decodeWorkspace = Schema.decodeUnknownOption(WorkspaceProposalCard);

const WORKSPACE_TOOLS = [WORKSPACE_CREATE_TOOL, WORKSPACE_UPDATE_TOOL].map(
  (name) => `${APP_TOOL_PREFIX}${name}`,
);

/**
 * A `workspace_create` or `workspace_update` card's whole change: the projects, then each setting
 * before → after, or `undefined` for any other approval. A card that doesn't decode reads as any
 * other app tool's.
 */
export const workspaceProposal = (request: ApprovalRequest): WorkspaceProposalCard | undefined => {
  if (!WORKSPACE_TOOLS.includes(request.toolName)) return undefined;
  const card = decodeWorkspace(request.input);
  return card._tag === "None" ? undefined : card.value;
};

const decodeMcpServer = Schema.decodeUnknownOption(McpServerProposalCard);

/**
 * A `mcp_server_propose` card: the server whole, as it would be written, with where and what it
 * replaces, or `undefined` for any other approval. A card that doesn't decode reads as any other
 * app tool's.
 */
export const mcpServerProposal = (request: ApprovalRequest): McpServerProposalCard | undefined => {
  if (request.toolName !== `${APP_TOOL_PREFIX}${MCP_SERVER_PROPOSE_TOOL}`) return undefined;
  const card = decodeMcpServer(request.input);
  return card._tag === "None" ? undefined : card.value;
};

/**
 * The sentence an app tool's card leads with: the server's own description of this call
 * (`describe`), or of the tool. `undefined` for any other tool, and for an app tool that came with
 * no description, whose cards lead with `approvalSubject` as they always have.
 *
 * An app tool's input is the agent's whole argument object, so its subject is that object as one
 * line of JSON: a forced `spawn_worker` card once showed a brief of several hundred escaped words
 * under a description that had already said what was being asked.
 */
export const appToolSummary = (request: ApprovalRequest): string | undefined => {
  if (!request.toolName.startsWith(APP_TOOL_PREFIX)) return undefined;
  const description = request.description?.trim();
  return description === undefined || description === "" ? undefined : revealHidden(description);
};

/**
 * An approval whose whole input has to be read before it is answered: a `report_issue` posts that
 * text to a shared repo, a `settings_propose` changes Gram's own settings, a `mcp_server_propose`
 * adds a server (perhaps a program to run) to the agents' own config, a `workspace_create` or
 * `workspace_update` decides which repos a workspace reaches and what its agents may do, and an
 * agent's form submission or held page requests (`browser_*` with a `control`) send what its
 * details list to a public site. It is never answered from its summary alone, so compact cards show
 * its details and the inbox never folds it into an "Allow all". Nor is any approval whose input or
 * description hides or reorders text (`approvalHidesText`): what it reads as is not what runs, so
 * it is read whole, its hidden characters shown as markers, before it is answered. One with no
 * Allow at all (`allowWithheld`) is opened in its thread, where it can only be denied.
 */
export const mustReadDetails = (request: ApprovalRequest): boolean =>
  request.allowWithheld !== undefined ||
  approvalHidesText(request) ||
  request.toolName === `${APP_TOOL_PREFIX}report_issue` ||
  request.toolName === `${APP_TOOL_PREFIX}${SETTINGS_PROPOSE_TOOL}` ||
  request.toolName === `${APP_TOOL_PREFIX}${MCP_SERVER_PROPOSE_TOOL}` ||
  WORKSPACE_TOOLS.includes(request.toolName) ||
  (request.toolName.startsWith(`${APP_TOOL_PREFIX}browser_`) &&
    typeof request.input["control"] === "string");

/**
 * An approval whose card opens its details: what must be read in full, and a `send_worker`, whose
 * details say where the worker goes, what it works from and on which model. That one can still be
 * answered from the Inbox and kept with others.
 */
export const opensDetails = (request: ApprovalRequest): boolean =>
  mustReadDetails(request) || request.toolName === `${APP_TOOL_PREFIX}send_worker`;

const CHROME_TOOL = /^mcp__claude-in-chrome__(.+)$/;

const SERVER_PROMPT = /^mcp__(.+)__elicitation$/;

/**
 * An agent asking to act in the person's own browser or on their computer, in words: what it would
 * do as the card's title, and what it would do it to as labelled lines. The whole input stays under
 * Details. `undefined` for every other approval.
 */
export interface BrowserAsk {
  readonly title: string;
  readonly fields: readonly ApprovalDetailField[];
  /** What the prompt itself says, for a server's own prompt. */
  readonly message?: string | undefined;
}

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).host || undefined;
  } catch {
    return undefined;
  }
};

const point = (value: unknown): string | undefined =>
  Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === "number")
    ? `${value[0]}, ${value[1]}`
    : undefined;

const COMPUTER_ACTIONS: Readonly<Record<string, string>> = {
  left_click: "Click",
  right_click: "Right-click",
  double_click: "Double-click",
  triple_click: "Triple-click",
  left_click_drag: "Drag",
  type: "Type",
  key: "Press a key",
  scroll: "Scroll",
  hover: "Point at something",
};

const CHROME_TOOLS: Readonly<Record<string, string>> = {
  form_input: "Fill in a field",
  javascript_tool: "Run a script",
  tabs_create_mcp: "Open a new tab",
  tabs_close_mcp: "Close a tab",
  upload_image: "Upload an image",
  file_upload: "Upload a file",
  resize_window: "Resize the window",
};

const browserAskOf = (request: ApprovalRequest): BrowserAsk | undefined => {
  const { input } = request;
  const prompt = SERVER_PROMPT.exec(request.toolName);
  if (prompt !== null) {
    const app = text(input["app"]);
    const server = text(input["server"]) ?? prompt[1]!;
    const fields = [{ label: "Asked by", value: server }];
    const message = request.description?.trim();
    if (
      message !== undefined &&
      message.endsWith("?") &&
      message.length <= 80 &&
      !message.includes("\n")
    )
      return { title: message, fields };
    return {
      title: app === undefined ? `Allow ${request.displayName}?` : `Let it use ${app}?`,
      fields,
      message: message === "" ? undefined : message,
    };
  }
  const tool = CHROME_TOOL.exec(request.toolName)?.[1];
  if (tool === undefined) return undefined;
  const fields: ApprovalDetailField[] = [];
  const add = (label: string, value: string | undefined) => {
    if (value !== undefined) fields.push({ label, value });
  };
  let verb: string;
  if (tool === "navigate") {
    const url = text(input["url"]);
    const host = url === undefined ? undefined : hostOf(url);
    verb = host === undefined ? "Open a page" : `Open ${host}`;
    add("Address", url);
  } else if (tool === "computer") {
    const action = text(input["action"]);
    verb = (action && COMPUTER_ACTIONS[action]) ?? (action ? `Do “${action}”` : "Act");
    add("At", point(input["coordinate"]));
    add("From", point(input["start_coordinate"]));
    add(action === "key" ? "Keys" : "Text", text(input["text"]));
    add("Direction", text(input["scroll_direction"]));
  } else {
    verb = CHROME_TOOLS[tool] ?? `Use ${tool.replace(/_mcp$/, "").replaceAll("_", " ")}`;
    add("Address", text(input["url"]));
    add(
      tool === "javascript_tool" ? "Script" : "Text",
      text(input["value"]) ?? text(input["text"]),
    );
  }
  return { title: `${verb} in your browser?`, fields };
};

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
  const named = COMMAND_WORD.test(second) && !second.startsWith("-");
  return `Run ${named ? `${first} ${second}` : first}?`;
};

/** What an approval card asks when neither the request nor its browser call has a title. */
export const allowAsk = ({ toolName, displayName, input }: ApprovalRequest): string =>
  toolName === "Bash" && typeof input["command"] === "string"
    ? commandAsk(input["command"])
    : `Allow ${displayName}?`;

/** `browserAskOf`, each of its words as it reads: a hiding character shows as its marker. */
export const browserAsk = (request: ApprovalRequest): BrowserAsk | undefined => {
  const ask = browserAskOf(request);
  if (ask === undefined) return undefined;
  return {
    title: revealHidden(ask.title),
    fields: ask.fields.map((field) => ({ label: field.label, value: revealHidden(field.value) })),
    ...(ask.message === undefined ? {} : { message: revealHidden(ask.message) }),
  };
};

/** A browser ask on one line, for a list's row: "Click in your browser: 912, 418". */
export const browserAskLine = (request: ApprovalRequest): string | undefined => {
  const ask = browserAsk(request);
  if (ask === undefined) return undefined;
  const what = ask.title.replace(/\?$/, "");
  const first = ask.message === undefined ? ask.fields[0]?.value : undefined;
  return first === undefined ? what : `${what}: ${first.replace(/\s+/g, " ")}`;
};

export interface ApprovalDetailField {
  readonly label: string;
  readonly value: string;
}

const subjectKey = (input: ApprovalRequest["input"]): string | undefined =>
  ["command", "file_path", "url"].find((key) => typeof input[key] === "string");

const EXTRA_VALUE_MAX = 80;

/**
 * The input's other arguments, beside the one `approvalSubject` shows: an Allow covers all of them,
 * and they are what tells two approvals of the same command apart, such as a `timeout`. A
 * `description` the card already shows is left out, and a long value is cut short.
 */
export const approvalExtras = (request: ApprovalRequest): ApprovalDetailField[] => {
  const key = subjectKey(request.input);
  if (key === undefined) return [];
  return Object.entries(request.input).flatMap(([label, value]) => {
    if (label === key || value === undefined) return [];
    if (label === "description" && value === request.description) return [];
    const text = revealHidden(typeof value === "string" ? value : JSON.stringify(value)).replace(
      /\s+/g,
      " ",
    );
    return [
      {
        label,
        value: text.length > EXTRA_VALUE_MAX ? `${text.slice(0, EXTRA_VALUE_MAX - 1)}…` : text,
      },
    ];
  });
};

/**
 * An app tool's input behind its card's "Details": a spawn as labelled fields, its scope and its
 * brief, anything else as indented JSON. Every string in it is agent-authored and is shown as
 * plain text.
 */
export type ApprovalDetails =
  | {
      readonly kind: "spawn";
      readonly fields: readonly ApprovalDetailField[];
      readonly scope: readonly string[];
      readonly brief: string;
    }
  | {
      readonly kind: "issue";
      readonly fields: readonly ApprovalDetailField[];
      /** The issue's body exactly as it is posted, diagnostics footer included. */
      readonly body: string;
    }
  | { readonly kind: "json"; readonly text: string };

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

const texts = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.flatMap((item) => text(item) ?? []) : [];

const issueDetails = (input: ApprovalRequest["input"]): ApprovalDetails | undefined => {
  const repo = text(input["repo"]);
  const title = text(input["title"]);
  const body = input["body"];
  if (repo === undefined || title === undefined || typeof body !== "string") return undefined;
  return {
    kind: "issue",
    fields: [
      { label: "Repo", value: repo },
      { label: "Labels", value: texts(input["labels"]).join(", ") },
      { label: "Title", value: title },
    ],
    body,
  };
};

const SEND_WORKER = `${APP_TOOL_PREFIX}send_worker`;

const sendDetails = (input: ApprovalRequest["input"]): ApprovalDetails | undefined => {
  const project = text(input["project"]);
  const brief = text(input["brief"]);
  if (project === undefined || brief === undefined) return undefined;
  const repository = text(input["repository"]);
  const organisation = text(input["organisation"]);
  const model = text(input["model"]);
  const workerModel = text(input["workerModel"]);
  const rows: ReadonlyArray<readonly [string, string | undefined]> = [
    ["Runs in", text(input["workspace"])],
    ["Rules", organisation === undefined ? undefined : `${organisation}'s rules and approvals`],
    ["Why", text(input["reason"])],
    ["Repository", repository ?? project],
    [
      "Works from",
      `What is pushed to ${repository ?? "the repository's remote"}${text(input["branch"]) === undefined ? "" : ` (${text(input["branch"])})`}. Nothing uncommitted on this computer goes with it.`,
    ],
    [
      "Model",
      model === undefined
        ? undefined
        : workerModel === undefined || workerModel === model
          ? model
          : `${model}, as that workspace starts threads, not ${workerModel} that workers here run on`,
    ],
    [
      "Then",
      "It shows under this orchestrator with a cloud mark and keeps running while this computer sleeps. Its pull request brings the work back.",
    ],
  ];
  return {
    kind: "spawn",
    fields: rows.flatMap(([label, value]) => (value === undefined ? [] : [{ label, value }])),
    scope: [],
    brief,
  };
};

/** The folded details of an app tool's card. A spawn missing its project or brief reads as JSON. */
export const approvalDetails = (request: ApprovalRequest): ApprovalDetails => {
  const input: ApprovalRequest["input"] = Object.fromEntries(fieldsOf(revealValue(request.input)));
  const json: ApprovalDetails = { kind: "json", text: JSON.stringify(input, null, 2) };
  if (request.toolName === `${APP_TOOL_PREFIX}report_issue`) return issueDetails(input) ?? json;
  if (request.toolName === SEND_WORKER) return sendDetails(input) ?? json;
  if (request.toolName !== `${APP_TOOL_PREFIX}spawn_worker`) return json;
  const project = text(input["project"]);
  const brief = text(input["brief"]);
  if (project === undefined || brief === undefined) return json;
  const alsoIn = texts(input["alsoIn"]);
  const model = [text(input["model"]), text(input["effort"])].flatMap((part) => part ?? []);
  const readAlso = texts(input["readAlso"]);
  const rows: ReadonlyArray<readonly [string, string | undefined]> = [
    [alsoIn.length === 0 ? "Project" : "Projects", [project, ...alsoIn].join(", ")],
    ["Feature", text(input["feature"])],
    ["Group", text(input["group"])],
    ["Title", text(input["title"])],
    ["Branch", text(input["branch"])],
    ["Base", text(input["base"])],
    ["Model", model.length === 0 ? undefined : model.join(" · ")],
    ["May read", readAlso.length === 0 ? undefined : readAlso.join(", ")],
  ];
  return {
    kind: "spawn",
    fields: rows.flatMap(([label, value]) => (value === undefined ? [] : [{ label, value }])),
    scope: texts(input["scope"]),
    brief,
  };
};

/** How far a saved "always" reaches, from narrowest to widest. */
export type AlwaysReach = "thread" | "repository" | "project" | "everywhere";

/** One thing an "Always allow" saves: the rule as its agent stores it, and where. */
export interface AlwaysRule {
  /** The rule in the agent's own spelling: `Bash(git push:*)`, a folder, a mode, or a host. */
  readonly rule: string;
  /** "Allow", "Deny" or "Ask": what the rule does to a matching call. */
  readonly behavior: string;
  readonly reach: AlwaysReach;
  /** How it reaches there, in words: "until its agent session ends". */
  readonly scope: string;
  /** Where it is kept, when that is a file or a setting the user can open. */
  readonly kept: string | undefined;
}

const DESTINATION: Readonly<
  Record<PermissionUpdateDestination, { reach: AlwaysReach; scope: string; kept?: string }>
> = {
  session: { reach: "thread", scope: "until its agent session ends" },
  cliArg: { reach: "thread", scope: "until its agent session ends" },
  localSettings: {
    reach: "repository",
    scope: "the main checkout and all its worktrees, for you only, after this worktree is gone too",
    kept: ".claude/settings.local.json at the repository root",
  },
  projectSettings: {
    reach: "project",
    scope: "everyone working in this folder, and everyone with the repository once it is committed",
    kept: ".claude/settings.json",
  },
  userSettings: {
    reach: "everywhere",
    scope: "every project on this machine that uses this Claude configuration, inside Gram and out",
    kept: "Claude Code user settings",
  },
};

const BEHAVIOR: Readonly<Record<PermissionBehavior, string>> = {
  allow: "Allow",
  deny: "Deny",
  ask: "Ask",
};

const MODE_WORDS: Readonly<Record<string, string>> = {
  default: "Ask before edits and commands",
  acceptEdits: "Accept edits without asking",
  plan: "Plan mode",
  bypassPermissions: "Bypass permissions",
  dontAsk: "Don't ask",
  auto: "Auto",
};

/**
 * What the card's "Always allow…" would save, rule by rule, exactly as the agent's suggestions say,
 * so the user reads the rule and its reach before it is kept. A browse card's "always" is the host
 * in Settings → General → Agent may browse, which every workspace shares. Empty when the card has
 * nothing to save: a Codex card, whose cards never carry a rule (`suggestions: []`), offers no
 * "always" at all.
 */
export const alwaysRules = (request: ApprovalRequest): AlwaysRule[] => {
  if (request.browseHost !== undefined) {
    return [
      {
        rule: request.browseHost,
        behavior: "Browse",
        reach: "everywhere",
        scope: "any agent may open it without asking",
        kept: "Settings → General → Agent may browse",
      },
    ];
  }
  return request.suggestions.flatMap((update): AlwaysRule[] => {
    const where = DESTINATION[update.destination];
    const at = { reach: where.reach, scope: where.scope, kept: where.kept };
    switch (update.type) {
      case "addRules":
      case "replaceRules":
        return update.rules.map((rule) => ({
          rule:
            rule.ruleContent === undefined
              ? rule.toolName
              : `${rule.toolName}(${rule.ruleContent})`,
          behavior: BEHAVIOR[update.behavior],
          ...at,
        }));
      case "removeRules":
        return update.rules.map((rule) => ({
          rule:
            rule.ruleContent === undefined
              ? rule.toolName
              : `${rule.toolName}(${rule.ruleContent})`,
          behavior: "Remove",
          ...at,
        }));
      case "addDirectories":
        return update.directories.map((directory) => ({
          rule: directory,
          behavior: "Add folder",
          ...at,
        }));
      case "removeDirectories":
        return update.directories.map((directory) => ({
          rule: directory,
          behavior: "Remove folder",
          ...at,
        }));
      case "setMode":
        return [{ rule: MODE_WORDS[update.mode] ?? update.mode, behavior: "Mode", ...at }];
    }
  });
};

/**
 * The approval verbs, the same on the thread's card, in the Inbox, on the Work list and in a desktop
 * notification: "Allow once", "Always allow this rule…" and "Deny". An answer for several equal
 * asks at once counts them: "Allow 3 once".
 */
export const ALLOW_ONCE = "Allow once";
export const DENY = "Deny";
export const allowOnceLabel = (count: number): string =>
  count > 1 ? `Allow ${count} once` : ALLOW_ONCE;
export const allowedOnceDone = (count: number): string =>
  count > 1 ? `Allowed ${count} once` : "Allowed once";
export const deniedDone = (count: number): string => (count > 1 ? `Denied ${count}` : "Denied");

/**
 * "Always allow", saved: "Always allow this rule", or "Always allow these 2 rules". Its first press
 * only shows what it would keep, so that button ends in an ellipsis (`alwaysAllowOpenLabel`).
 */
export const alwaysAllowLabel = (count: number): string =>
  count === 1 ? "Always allow this rule" : `Always allow these ${count} rules`;
export const alwaysAllowOpenLabel = (count: number): string => `${alwaysAllowLabel(count)}…`;

/** Whether a card offers "always": it has a rule to show, its scopes allow it, and it can allow. */
export const canAlwaysAllow = (request: ApprovalRequest): boolean =>
  request.allowWithheld === undefined &&
  alwaysRules(request).length > 0 &&
  (request.scopes?.includes("always") ?? true);

/** The three labelled lines of what an "always" keeps. */
export interface AlwaysRuleLines {
  /** "Allow Bash(git push:*)". */
  readonly rule: string;
  /** "This repository: the main checkout and all its worktrees, …". */
  readonly appliesTo: string;
  /** Where it is written, when the user can open it. */
  readonly savedIn: string | undefined;
}

export const REACH_WORD: Readonly<Record<AlwaysReach, string>> = {
  thread: "This thread",
  repository: "This repository",
  project: "This project",
  everywhere: "Everywhere",
};

export const alwaysRuleLines = (rule: AlwaysRule): AlwaysRuleLines => ({
  rule: `${rule.behavior} ${rule.rule}`,
  appliesTo: `${REACH_WORD[rule.reach]}: ${rule.scope}`,
  savedIn: rule.kept,
});

/** What answering an approval did, in the scope that was chosen. */
export interface ApprovalReceipt {
  readonly decision: "once" | "always" | "deny";
  /** "Allowed once", "Always allowed" or "Denied". */
  readonly label: string;
  /** What it answered: the rule(s) an "always" kept, else the call. */
  readonly subject: string;
  /** For an "always": how far it reaches and where it is kept. */
  readonly scope?: string | undefined;
}

export const approvalReceipt = (
  request: ApprovalRequest,
  decision: ApprovalReceipt["decision"],
): ApprovalReceipt => {
  const command = request.input["command"];
  const call =
    typeof command === "string" ? command : (browserAskLine(request) ?? request.displayName);
  if (decision === "deny") return { decision, label: "Denied", subject: call };
  if (decision === "once") return { decision, label: "Allowed once", subject: call };
  const rules = alwaysRules(request);
  const first = rules[0];
  const reaches = new Set(rules.map((rule) => rule.reach));
  const kept = new Set(rules.map((rule) => rule.kept));
  return {
    decision,
    label: "Always allowed",
    subject: rules.map((rule) => rule.rule).join(", ") || call,
    scope:
      first === undefined
        ? undefined
        : [
            reaches.size === 1 ? REACH_WORD[first.reach] : undefined,
            kept.size === 1 && first.kept !== undefined ? `saved in ${first.kept}` : undefined,
          ]
            .filter((part) => part !== undefined)
            .join(" · ") || undefined,
  };
};
