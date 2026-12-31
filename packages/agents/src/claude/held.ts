import type { UserInput } from "@gram/contracts";
import { realpathSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { record } from "../acp/json.ts";
import { gitRunsNothing } from "../commands-none.ts";
import {
  HELD_PATH_REFUSAL,
  heldGlob,
  type HeldFolders,
  heldRead,
  heldWrite,
  makeHeldAttachments,
  withoutOtherCommands,
  withoutOutsideMentions,
} from "../held-paths.ts";
import type { OpenSessionOptions } from "../host.ts";
import { READ_ONLY_TOOLS } from "../read-only.ts";
import { APP_TOOL_SERVER } from "./apptools.ts";
import { CONFINED_MCP } from "./confined.ts";

/**
 * Claude Code's own tools in a session that runs no commands: none starts a program. A helper that
 * `Agent` starts has these same tools, and each of its calls is checked as the session's own are.
 */
export const HELD_TOOLS: ReadonlyArray<string> = [
  "Agent",
  "Read",
  "Write",
  "Edit",
  "Glob",
  "Grep",
  "Skill",
  "TodoWrite",
  "WebSearch",
];

/** What a call to anything else is refused with. */
export const HELD_TOOL_REFUSAL =
  "This thread runs no commands: it has its file tools, its skills, web search, its connectors and helper agents with the same, and nothing else.";

/** What a helper asked to work elsewhere (a worktree, another folder or machine) is refused with. */
export const HELD_AGENT_REFUSAL =
  "A helper here works in this thread's own folder. Start it again with only what it should do.";

const AGENT_KEYS: ReadonlySet<string> = new Set([
  "description",
  "prompt",
  "subagent_type",
  "model",
  "run_in_background",
]);

/**
 * Settings no file can undo, since a held session loads none: no hook but Gram's own, no command in
 * a skill's text, none of claude.ai's connectors and none of the skills Claude Code ships, some of
 * which start work of their own.
 */
export const HELD_SETTINGS = {
  disableAllHooks: true,
  disableSkillShellExecution: true,
  disableClaudeAiConnectors: true,
  disableBundledSkills: true,
} as const;

/**
 * `o` as a session that runs no commands is opened: with no folder but its own, no browser, no
 * shared server (one may be a program) and no way to other sessions. As it is when it isn't one.
 */
export const asHeld = (o: OpenSessionOptions): OpenSessionOptions => {
  if (o.commands !== "none") return o;
  const {
    additionalDirectories: _additionalDirectories,
    sharedMcpServers: _sharedMcpServers,
    peerMessaging: _peerMessaging,
    browserSurfaces: _browserSurfaces,
    browserScope: _browserScope,
    browserAsk: _browserAsk,
    ...rest
  } = o;
  return { ...rest, browser: false };
};

/** The child's variables for a held session: `env`, and git and memory kept from running or writing. */
export const heldEnv = (env: Readonly<Record<string, string>>): Record<string, string> => ({
  ...env,
  ...CONFINED_MCP.env,
  ...gitRunsNothing(env),
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
});

const KEPT_FRONTMATTER: ReadonlySet<string> = new Set([
  "name",
  "description",
  "when_to_use",
  "argument-hint",
  "arguments",
  "user-invocable",
  "disable-model-invocation",
  "license",
  "version",
]);

/**
 * A skill's text for a held session: of its settings only what names and describes it, so none
 * starts an agent, approves a tool or adds a hook, and no mention of a file outside the folders.
 */
export const heldSkillText = (text: string, folders: HeldFolders): string => {
  const found = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const body = withoutOutsideMentions(text.slice(found?.[0].length ?? 0), folders);
  if (found === null) return body;
  let keeping = false;
  const kept = (found[1] ?? "").split(/\r?\n/).filter((line) => {
    if (/^\s/.test(line) || line === "") return keeping;
    const key = /^([A-Za-z_-]+)[ \t]*:/.exec(line)?.[1];
    keeping = key !== undefined && KEPT_FRONTMATTER.has(key);
    return keeping;
  });
  return `---\n${kept.join("\n")}\n---\n${body}`;
};

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MOST_SKILLS = 64;
const MOST_BYTES = 32 * 1024 * 1024;

const copySkill = async (
  from: string,
  to: string,
  folders: HeldFolders,
  room: { left: number },
) => {
  await mkdir(to, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    if (entry.isDirectory()) await copySkill(source, target, folders, room);
    if (!entry.isFile()) continue;
    room.left -= (await lstat(source)).size;
    if (room.left < 0) throw new Error("The thread's skills are too large.");
    if (entry.name.toLowerCase().endsWith(".md"))
      await writeFile(target, heldSkillText(await readFile(source, "utf8"), folders), {
        mode: 0o600,
      });
    else await cp(source, target);
  }
};

const stageSkills = async (folder: string, stage: string, folders: HeldFolders) => {
  const from = join(folder, ".claude", "skills");
  await mkdir(join(stage, ".claude-plugin"), { recursive: true, mode: 0o700 });
  await mkdir(join(stage, "skills"), { mode: 0o700 });
  await writeFile(
    join(stage, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: APP_TOOL_SERVER, version: "1.0.0" }),
  );
  const names: Array<string> = [];
  const room = { left: MOST_BYTES };
  if (!heldRead(from, folders)) return names;
  for (const entry of await readdir(from, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !SKILL_NAME.test(entry.name) || names.length >= MOST_SKILLS)
      continue;
    const skill = await lstat(join(from, entry.name, "SKILL.md")).catch(() => undefined);
    if (skill?.isFile() !== true) continue;
    await copySkill(join(from, entry.name), join(stage, "skills", entry.name), folders, room);
    names.push(entry.name);
  }
  return names;
};

const RUNS_HERE = ["compact", "context", "usage"];

const whole = (value: unknown) => value === undefined || value === "";

/** What holds one session to running no commands. */
export interface HeldSession {
  /** Claude Code's own tools it is offered. */
  readonly tools: ReadonlyArray<string>;
  /** The folder of Gram's its skills are loaded from, as a plugin. */
  readonly stage: string;
  readonly skills: ReadonlyArray<string>;
  /** Whether a slash command is one its person may run. */
  readonly takes: (command: string) => boolean;
  /** Why a call is refused, whatever the mode and the person's rules say. */
  readonly refusal: (toolName: string, input: unknown) => string | undefined;
  /** Whether a call only reads what the session may read, so no card asks about it. */
  readonly reads: (toolName: string) => boolean;
  /** What a person or Gram says to it, with no file put in from outside and no other command. */
  readonly said: (input: UserInput) => UserInput;
  readonly remove: () => Promise<void>;
}

/**
 * Readies a session that runs no commands: its skills staged, and the second layer that refuses a
 * call its tool list should have kept away. `sessionId` names the session whose saved results
 * (`tool-results` under `configDir`) it may read back.
 */
export const holdSession = async (
  o: OpenSessionOptions,
  configDir: string | undefined,
  sessionId: () => string,
): Promise<HeldSession> => {
  const stage = realpathSync(await mkdtemp(join(tmpdir(), "gram-skills-")));
  const attachments = makeHeldAttachments(o.threadId);
  const savedResult = (real: string): boolean => {
    if (configDir === undefined) return false;
    let projects: string;
    try {
      projects = realpathSync(join(configDir, "projects"));
    } catch {
      return false;
    }
    const rest = relative(projects, real);
    const [, id, kind] = rest.split(/[\\/]/);
    return !isAbsolute(rest) && id === sessionId() && kind === "tool-results";
  };
  const folders: HeldFolders = {
    roots: [o.cwd, ...(o.tmpDir === undefined ? [] : [o.tmpDir])],
    reads: (real) =>
      !relative(stage, real).startsWith("..") || attachments.reads(real) || savedResult(real),
  };
  const remove = () => rm(stage, { recursive: true, force: true }).catch(() => undefined);
  const skills = await stageSkills(o.cwd, stage, { roots: [o.cwd] }).catch(
    async (error: unknown) => {
      await remove();
      throw error;
    },
  );
  const tools = o.readOnly === true ? READ_ONLY_TOOLS : HELD_TOOLS;
  const commands = new Set([
    ...RUNS_HERE,
    ...skills.flatMap((name) => [name, `${APP_TOOL_SERVER}:${name}`]),
  ]);
  const server =
    o.mcpServer === undefined || o.readOnly === true
      ? undefined
      : `mcp__${o.mcpServer.name.replace(/[^A-Za-z0-9_-]/g, "_")}__`;
  const reaches = (toolName: string, input: Readonly<Record<string, unknown>>): boolean => {
    switch (toolName) {
      case "Read":
        return heldRead(input["file_path"], folders);
      case "Write":
      case "Edit":
        return heldWrite(input["file_path"], folders);
      case "Glob":
        return (
          heldGlob(input["pattern"]) && (whole(input["path"]) || heldRead(input["path"], folders))
        );
      case "Grep":
        return (
          (whole(input["glob"]) || heldGlob(input["glob"])) &&
          (whole(input["path"]) || heldRead(input["path"], folders))
        );
      case "Agent":
        return Object.entries(input).every(([key, value]) => AGENT_KEYS.has(key) || whole(value));
      default:
        return true;
    }
  };
  return {
    tools,
    stage,
    skills,
    takes: (command) => commands.has(command),
    refusal: (toolName, input) =>
      server !== undefined && toolName.startsWith(server)
        ? undefined
        : !tools.includes(toolName)
          ? HELD_TOOL_REFUSAL
          : reaches(toolName, record(input))
            ? undefined
            : toolName === "Agent"
              ? HELD_AGENT_REFUSAL
              : HELD_PATH_REFUSAL,
    reads: (toolName) => READ_ONLY_TOOLS.includes(toolName),
    said: (input) => {
      attachments.note(input);
      return {
        ...input,
        text: withoutOtherCommands(withoutOutsideMentions(input.text, folders), commands),
      };
    },
    remove,
  };
};
