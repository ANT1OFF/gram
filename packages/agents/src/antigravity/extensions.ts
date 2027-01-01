import { basename, dirname } from "node:path";

import * as Predicate from "effect/Predicate";
import { MAIN_AGENT_APP_TOOLS } from "../app-tools.ts";
import type { AgentModel, PermissionMode, ReasoningVariant, TokenUsage } from "@gram/contracts";

import type { OutwardGate } from "../host.ts";
import { count, type Json, record, records, text } from "../acp/json.ts";
import { answerItself } from "../acp/permissions.ts";
import type { CardTool } from "../acp/mapper.ts";
import { GUARDED_FOLDERS } from "./workspace.ts";

const EFFORTS: ReadonlySet<string> = new Set(["none", "low", "medium", "high", "xhigh", "max"]);

/** The `session/new` config option with `id`. */
export const configOption = (opened: Json, id: string): Json =>
  records(opened["configOptions"]).find((option) => option["id"] === id) ?? {};

/**
 * The models a `session/new` lists, as the pickers show them: one per model of its `model` option,
 * with the thinking levels its `availableModels` pair that model with (`<model>-<level>`). The one
 * the new session is on is Antigravity's own default.
 */
export const antigravityModels = (opened: Json): ReadonlyArray<AgentModel> => {
  const paired = records(record(opened["models"])["availableModels"]).flatMap((model) => {
    const id = text(model["modelId"]);
    return id === undefined ? [] : [id];
  });
  const model = configOption(opened, "model");
  const current = text(model["currentValue"]);
  return records(model["options"]).flatMap((option): Array<AgentModel> => {
    const id = text(option["value"]);
    if (id === undefined) return [];
    const efforts = paired
      .filter((each) => each.startsWith(`${id}-`))
      .map((each) => each.slice(id.length + 1))
      .filter((effort): effort is ReasoningVariant => EFFORTS.has(effort));
    const description = text(option["description"]);
    return [
      {
        id,
        displayName: (text(option["name"]) ?? id)
          .replace(/^Gemini 4 (Neon|Carbon|Hydrogen)$/, "Gemini $1")
          .replace(/^gemini-helium$/, "Gemini Helium"),
        ...(description === undefined ? {} : { description }),
        supportsEffort: efforts.length > 0,
        ...(efforts.length > 0 ? { efforts } : {}),
        ...(id === current ? { isDefault: true } : {}),
      },
    ];
  });
};

const stripEffortSuffix = (
  raw: string,
): { readonly base: string; readonly effort: string } | undefined => {
  const dash = raw.lastIndexOf("-");
  if (dash <= 0) return undefined;
  const effort = raw.slice(dash + 1);
  if (!EFFORTS.has(effort)) return undefined;
  return { base: raw.slice(0, dash), effort };
};

/**
 * Resolves the session's active base model id from a `session/new`, `session/resume`, or
 * `session/load` response. Prefers `configOptions[id="model"].currentValue`, then falls back to
 * `models.currentModelId`, mapping paired `<model>-<effort>` ids (e.g. `gemini-4-neon-high`) back
 * to their base model id while preserving literal ids such as `gpt-oss-120b-medium`.
 */
export const antigravityCurrentModel = (
  opened: Json,
  models: ReadonlyArray<AgentModel>,
): string => {
  const fromConfig = text(configOption(opened, "model")["currentValue"]);
  if (fromConfig !== undefined && fromConfig !== "") return fromConfig;
  const modelsNode = record(opened["models"]);
  const raw = text(modelsNode["currentModelId"]);
  if (raw === undefined || raw === "") return "";
  if (models.some((each) => each.id === raw)) return raw;
  for (const candidate of models) {
    if (!raw.startsWith(`${candidate.id}-`)) continue;
    const suffix = raw.slice(candidate.id.length + 1);
    if (EFFORTS.has(suffix)) return candidate.id;
  }
  const split = stripEffortSuffix(raw);
  if (split === undefined) return raw;
  const available = records(modelsNode["availableModels"]).flatMap((entry) => {
    const id = text(entry["modelId"]);
    return id === undefined ? [] : [id];
  });
  if (available.length > 0) {
    const hasEffortSibling = available.some((id) => {
      if (id === raw || !id.startsWith(`${split.base}-`)) return false;
      return EFFORTS.has(id.slice(split.base.length + 1));
    });
    return hasEffortSibling ? split.base : raw;
  }
  return /^gemini-/i.test(split.base) ? split.base : raw;
};

const offersAuto = (opened: Json): boolean => {
  const modes = records(configOption(opened, "mode")["options"]);
  return modes.length === 0 || modes.some((each) => each["value"] === "auto");
};

/**
 * Antigravity's mode for a Gram mode. Plan and Allow edits are its own; Auto is its own auto mode,
 * whose classifier still asks about what it won't run. Bypass asks, and Gram answers every request
 * itself (`autoAnswer`), so leaving Bypass takes effect at once; `--dangerously-skip-permissions`
 * would hold for the process's life. Under an outward gate Auto asks too, so Gram sees each command,
 * and so it does where Antigravity offers no auto mode (`opened`): on a bare Gemini API key it
 * has none, and refuses a session put in it.
 */
export const antigravityMode = (
  mode: PermissionMode,
  gate: OutwardGate | undefined,
  opened: Json = {},
): "default" | "accept-edits" | "auto" | "plan" => {
  if (mode === "plan") return "plan";
  if (mode === "acceptEdits") return "accept-edits";
  if (mode === "auto" && gate === undefined && offersAuto(opened)) return "auto";
  return "default";
};

const EDIT_KEYS = ["Path", "TargetFile", "AbsolutePath", "file_path"];

/** Antigravity's own name for a call: its `name`, else the ACP title it opened with. */
export const antigravityToolName = (update: Json): string =>
  text(update["name"]) ?? text(update["title"]) ?? "tool";

const COMMAND_KEYS = ["CommandLine", "commandLine", "command_line", "Command", "command"];

/** The command line a call carries, whatever its kind. */
export const commandLineOf = (call: Json): string | undefined => {
  const input = record(call["rawInput"]);
  for (const key of COMMAND_KEYS) {
    const line = text(input[key]);
    if (line !== undefined) return line;
  }
  return undefined;
};

interface McpCall {
  readonly server: string;
  readonly tool: string;
  readonly input: Json;
}

const argumentsOf = (value: unknown): Json => {
  if (Predicate.isObject(value)) return record(value);
  return value === undefined || value === null ? {} : { Arguments: value };
};

const mcpCallOf = (name: string, input: Json, appToolsServer: string): McpCall | undefined => {
  if (name === "call_mcp_tool") {
    const server = text(input["ServerName"]);
    const tool = text(input["ToolName"]);
    if (server === undefined || tool === undefined) return undefined;
    return { server, tool, input: argumentsOf(input["Arguments"]) };
  }
  const app = `mcp_${appToolsServer}_`;
  if (!name.startsWith(app)) return undefined;
  const { toolSummary: _summary, ...rest } = input;
  return { server: appToolsServer, tool: name.slice(app.length), input: rest };
};

const isMcpName = (name: string | undefined): boolean =>
  name === "call_mcp_tool" || name?.startsWith("mcp_") === true;

const askedByHelper = (call: Json): boolean =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:/i.test(text(call["toolCallId"]) ?? "");

const STARTS_HELPERS: ReadonlySet<string> = new Set(["invoke_subagent", "swarm"]);

const inItsOwnCopy = (input: Json): boolean =>
  Object.entries(input).some(
    ([key, value]) =>
      key.toLowerCase() === "workspace" && value !== "" && value != null && value !== "inherit",
  );

const HARMLESS_TASK_ACTIONS: ReadonlySet<unknown> = new Set(["list", "status", "kill"]);

const taskAnswer = (
  mode: PermissionMode,
  gate: OutwardGate | undefined,
  action: unknown,
): "allow" | "deny" | undefined => {
  if (HARMLESS_TASK_ACTIONS.has(action)) return "allow";
  if (mode === "dontAsk") return "deny";
  return gate === undefined && (mode === "bypassPermissions" || mode === "auto")
    ? "allow"
    : undefined;
};

const serverNameNeverGrams = (server: string): string => {
  const plain = server.replace(/[^A-Za-z0-9_-]/g, "_");
  return /^gram(?:__|_*$)/.test(plain) ? `x-${plain}` : plain;
};

/**
 * The answer Gram gives a permission request itself (`answerItself`). Gram's app tools are the calls
 * whose own `name` and input (never the title the model can shape) are for this session's own name
 * of their server, which no other server can take; those only the main agent may call are refused
 * to a helper, whose calls carry its own conversation's id and a colon before theirs. Since 1.6.0 each MCP call is a `call_mcp_tool`
 * naming its server and tool, which Antigravity matches exactly; before, a tool had a name of its
 * own, `mcp_<server>_<tool>`, whose server is only certain for Gram's own. Antigravity's auto mode
 * asks the person about what its classifier won't run. Under an outward gate a call to any other server
 * shows its card in every mode, Bypass included. A change under `.agents` or `.agent`, where Antigravity reads a
 * workspace's hooks, MCP servers and plugins from, or under one of `configFolders` (Gram's own
 * config folder for it, by name), shows its card outside Bypass. `manage_task`, which Antigravity
 * asks about only for the hook in Gram's config folder, can type into a command still running, so
 * that shows its card wherever a command could and always under an outward gate: what is typed may be
 * half a command. Starting a helper is let through, as the helper asks about its own calls: Antigravity
 * asks for the same hook only so that Gram looks at the hooks the helper will read first. One on a copy
 * of the repository (`Workspace` `branch` or `share`) is refused: the copy
 * is made from the commit, whose hooks aren't in the work folder for Gram to see.
 */
export const autoAnswer = (
  mode: PermissionMode,
  gate: OutwardGate | undefined,
  call: Json,
  roots: ReadonlyArray<string>,
  appToolsServer: string,
  configFolders: ReadonlyArray<string> = [],
): "allow" | "deny" | undefined => {
  const name = text(call["name"]);
  const input = record(call["rawInput"]);
  if (name !== undefined && STARTS_HELPERS.has(name)) return inItsOwnCopy(input) ? "deny" : "allow";
  if (name === "manage_task") return taskAnswer(mode, gate, input["Action"]);
  const mcp = mcpCallOf(name ?? "", input, appToolsServer);
  const appTool = mcp?.server === appToolsServer;
  if (appTool && MAIN_AGENT_APP_TOOLS.has(mcp.tool) && askedByHelper(call)) return "deny";
  if (gate !== undefined && mode !== "dontAsk" && isMcpName(name) && !appTool) return undefined;
  return answerItself(mode, gate, call, roots, {
    appTool,
    command: isMcpName(name) ? undefined : commandLineOf(call),
    editKeys: EDIT_KEYS,
    autoAsks: true,
    guarded: [...GUARDED_FOLDERS, ...configFolders],
  });
};

/**
 * The name Gram's own Antigravity config folder (`--gemini-dir`, `<own folder>/.gemini`) is
 * guarded by: the folder Gram keeps it in, whose name is its own.
 */
export const configFolderName = (geminiDir: string): string => basename(dirname(geminiDir));

/**
 * Antigravity's tools as Gram's cards know them: Claude Code's names and input keys. An MCP call
 * takes the name every agent's cards give one, `mcp__<server>__<tool>`, Gram's own app tools as
 * `gram`'s, which another server that calls itself `gram` never passes for.
 * A tool it doesn't name keeps Antigravity's own name and input.
 */
export const toolFor = (name: string, input: Json, appToolsServer: string): CardTool => {
  const pick = (entries: ReadonlyArray<readonly [string, string]>) =>
    Object.fromEntries(
      entries.flatMap(([from, to]) => (input[from] === undefined ? [] : [[to, input[from]]])),
    );
  const mcp = mcpCallOf(name, input, appToolsServer);
  if (mcp !== undefined) {
    const server = mcp.server === appToolsServer ? "gram" : serverNameNeverGrams(mcp.server);
    return { name: `mcp__${server}__${mcp.tool}`, input: mcp.input };
  }
  switch (name) {
    case "run_command":
      return {
        name: "Bash",
        input: pick([
          ["CommandLine", "command"],
          ["toolSummary", "description"],
        ]),
      };
    case "read_file":
    case "view_file":
      return {
        name: "Read",
        input: pick([
          ["Path", "file_path"],
          ["AbsolutePath", "file_path"],
        ]),
      };
    case "edit_file":
    case "replace_file_content":
      return {
        name: "Edit",
        input: pick([
          ["Path", "file_path"],
          ["TargetFile", "file_path"],
          ["Target", "old_string"],
          ["TargetContent", "old_string"],
          ["Replacement", "new_string"],
          ["ReplacementContent", "new_string"],
        ]),
      };
    case "write_file":
    case "write_to_file":
      return {
        name: "Write",
        input: pick([
          ["Path", "file_path"],
          ["TargetFile", "file_path"],
          ["Content", "content"],
          ["CodeContent", "content"],
        ]),
      };
    case "grep_search":
      return {
        name: "Grep",
        input: pick([
          ["Query", "pattern"],
          ["SearchPath", "path"],
        ]),
      };
    case "find_by_name":
      return {
        name: "Glob",
        input: pick([
          ["Pattern", "pattern"],
          ["SearchDirectory", "path"],
        ]),
      };
    case "list_dir":
      return { name: "LS", input: pick([["DirectoryPath", "path"]]) };
    case "search_web":
      return { name: "WebSearch", input: pick([["query", "query"]]) };
    case "read_url_content":
      return { name: "WebFetch", input: pick([["Url", "url"]]) };
    default:
      return { name, input };
  }
};

const OUTPUT_MAX = 20_000;

/** What a finished call said: its text content, else the output its raw output carries. */
export const outputText = (update: Json): string => {
  const parts: Array<string> = [];
  for (const entry of records(update["content"])) {
    if (entry["type"] === "content") {
      const body = text(record(entry["content"])["text"]);
      if (body !== undefined && body !== "") parts.push(body);
    } else if (entry["type"] === "diff") {
      const path = text(entry["path"]);
      if (path !== undefined) parts.push(`Updated ${path}`);
    }
  }
  if (parts.length > 0) return parts.join("\n");
  return (text(record(update["rawOutput"])["output"]) ?? "").slice(0, OUTPUT_MAX);
};

/**
 * A turn's usage as the answer to `session/prompt` reports it. Antigravity counts cached input
 * apart from the rest, and its thinking as `thoughtTokens`.
 */
export const promptUsage = (result: Json): TokenUsage | undefined => {
  const usage = record(result["usage"]);
  if (Object.keys(usage).length === 0) return undefined;
  const cached = count(usage["cachedReadTokens"]);
  const written = count(usage["cachedWriteTokens"]);
  const thought = count(usage["thoughtTokens"]);
  return {
    inputTokens: count(usage["inputTokens"]),
    outputTokens: count(usage["outputTokens"]),
    ...(cached > 0 ? { cacheReadTokens: cached } : {}),
    ...(written > 0 ? { cacheWriteTokens: written } : {}),
    ...(thought > 0 ? { reasoningTokens: thought } : {}),
  };
};
