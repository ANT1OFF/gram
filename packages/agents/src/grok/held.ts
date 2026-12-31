import { AgentUnavailable, type PermissionMode, type UserInput } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { realpathSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { AcpHeld } from "../acp/agent.ts";
import { type Json, record, records, text } from "../acp/json.ts";
import { EDIT_PATH_KEYS } from "../acp/permissions.ts";
import { APP_TOOLS_SERVER_NAME } from "../app-tools.ts";
import { gitRunsNothing } from "../commands-none.ts";
import {
  type HeldFolders,
  heldRead,
  heldWrite,
  withoutOtherCommands,
  withoutOutsideMentions,
} from "../held-paths.ts";
import type { OpenSessionOptions, OutwardGate } from "../host.ts";
import { grokToolName } from "./mapper.ts";

/**
 * Grok Build's own tools in a session that runs no commands, as its agent profile lists them
 * (1.0.120). A name it doesn't know doesn't narrow the list, it brings the whole toolset back, so a
 * session opens only once Grok says what it offers (`heldToolsProblem`).
 */
export const GROK_HELD_TOOLS: ReadonlyArray<string> = [
  "read_file",
  "search_replace",
  "write",
  "list_dir",
  "grep",
  "todo_write",
  "search_tool",
  "use_tool",
];

const WRITES: ReadonlySet<string> = new Set(["search_replace", "write"]);
const READS: ReadonlySet<string> = new Set(["read_file", "list_dir", "grep"]);
const PATH_KEYS = [...EDIT_PATH_KEYS, "target_directory"];
const COMMANDS: ReadonlySet<string> = new Set(["compact", "context", "session-info"]);

/** The arguments a held session starts with: `denied` rules and an agent profile of its own. */
export const heldGrokArgs = (
  profile: string,
  denied: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  "--no-subagents",
  "--disable-web-search",
  "--no-memory",
  "--no-plan",
  ...denied.flatMap((rule) => ["--deny", rule]),
  "--permission-mode",
  "default",
  "agent",
  "--no-leader",
  "--agent-profile",
  profile,
  "stdio",
];

const profileText = (skills: ReadonlyArray<string>) => `---
name: gram-held
description: A thread that runs no commands
prompt_mode: full
tools: ${GROK_HELD_TOOLS.join(", ")}
---
You can't run commands, start agents or fetch pages in this thread. You read, write and search files in its own folder, and use its connectors.
${
  skills.length === 0
    ? ""
    : `
# Skills

This thread has skills: instructions for a kind of task, each a file. When a task is one that a skill is for, read its file first and follow it, except for steps that run a command.

${skills.join("\n")}
`
}`;

const MOST_SKILLS = 64;

const skillsOf = async (cwd: string, folders: HeldFolders): Promise<ReadonlyArray<string>> => {
  const from = join(cwd, ".grok", "skills");
  const names = await readdir(from).catch(() => []);
  const lines = await Promise.all(
    names
      .toSorted((a, b) => a.localeCompare(b))
      .slice(0, MOST_SKILLS)
      .map(async (name) => {
        const path = join(from, name, "SKILL.md");
        if (!heldRead(path, folders)) return [];
        const said = await readFile(path, "utf8").catch(() => undefined);
        if (said === undefined) return [];
        const about = /^description:[ \t]*(.*)$/m.exec(said.slice(0, 4_096))?.[1] ?? "";
        return [`- ${name} (${path}): ${about.slice(0, 1_024)}`];
      }),
  );
  return lines.flat();
};

/**
 * Why the tools Grok says it offers aren't only the held ones and those of `servers`; `undefined`
 * when they are. Grok says it in `available_commands_update`, as `_meta.tools`.
 */
export const heldToolsProblem = (
  tools: unknown,
  servers: ReadonlyArray<string>,
): string | undefined => {
  if (!Array.isArray(tools) || tools.length === 0) return "it didn't say which tools it offers";
  const other = tools.filter((tool) => {
    const name = typeof tool === "string" ? tool : text(record(tool)["name"]);
    return (
      name === undefined ||
      !(GROK_HELD_TOOLS.includes(name) || servers.some((server) => name.startsWith(`${server}__`)))
    );
  });
  return other.length === 0
    ? undefined
    : `it offers ${other.length === 1 ? "a tool" : `${other.length} tools`} this thread may not have`;
};

const PLAIN_PATH = /^\/[A-Za-z0-9 _.@+=:~%/-]+$/;

const namesBut = (names: ReadonlySet<string>): ReadonlyArray<string> => {
  const starts = new Set([""]);
  for (const name of names)
    for (let end = 1; end <= name.length; end++) starts.add(name.slice(0, end));
  return [...starts].flatMap((start) => {
    const next = [
      ...new Set(
        [...names].flatMap((name) =>
          name.length > start.length && name.startsWith(start) ? [name.charAt(start.length)] : [],
        ),
      ),
    ].toSorted((a, b) => Number(a === "-") - Number(b === "-"));
    return [
      ...(names.has(start) || start === "" || start === "." || start === ".." ? [] : [start]),
      next.length === 0 ? `${start}?*` : `${start}[!${next.join("")}]*`,
    ];
  });
};

/**
 * Patterns for every path that isn't in one of `roots`, those made later included, as Grok's
 * permission rules match them: each folder on the way to a root by itself, and beside it any name
 * but the ones that lead on. They start `/./`, which Grok reads as `/`; written `/`, its search
 * would also take them as names to skip under the thread's folder. Fails for a root whose name
 * holds what a pattern would read as its own.
 */
export const outsideOf = (roots: ReadonlyArray<string>): ReadonlyArray<string> => {
  const steps = roots.map((root) => {
    if (!PLAIN_PATH.test(root))
      throw new Error(`Grok Build can't be held to a folder named ${root}`);
    return root.split("/").filter((step) => step !== "");
  });
  const patterns: Array<string> = [];
  const walk = (at: string, under: ReadonlyArray<ReadonlyArray<string>>) => {
    if (under.some((rest) => rest.length === 0)) return;
    patterns.push(at === "/." ? "/./" : at);
    const names = new Set(under.flatMap((rest) => rest.slice(0, 1)));
    for (const name of namesBut(names)) patterns.push(`${at}/${name}`, `${at}/${name}/**`);
    for (const name of names)
      walk(
        `${at}/${name}`,
        under.flatMap((rest) => (rest[0] === name ? [rest.slice(1)] : [])),
      );
  };
  walk("/.", steps);
  return patterns;
};

const both = (paths: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(
    paths.flatMap((path) => {
      try {
        return [path, realpathSync(path)];
      } catch {
        return [path];
      }
    }),
  ),
];

const keptOfSessionsIn = (home: string, cwd: string): ReadonlyArray<string> =>
  both([cwd]).map((at) => join(home, "sessions", encodeURIComponent(at)));

const deniedRules = (
  reads: ReadonlyArray<string>,
  writes: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  "Bash",
  "WebFetch",
  ...outsideOf(both(reads)).map((pattern) => `Read(${pattern})`),
  ...outsideOf(both(writes)).map((pattern) => `Edit(${pattern})`),
  "Edit(/./**/.git)",
  "Edit(/./**/.git/**)",
];

const MCP_WITHIN_MS = 20_000;
const TOOLS_WITHIN_MS = 15_000;

const settled = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { promise, resolve: () => resolve() };
};

const within = (promise: Promise<void>, ms: number): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * Holds a Grok Build session to running no commands (`OpenSessionOptions.commands`): only its file
 * tools and its connectors, its files under the thread's folder and temp folder, and nothing it
 * says itself put in from outside. What Grok declares is checked before the first turn.
 */
export const holdGrok = (
  o: OpenSessionOptions,
  env: Readonly<Record<string, string | undefined>>,
  waits: { readonly toolsMs?: number; readonly mcpMs?: number } = {},
): Effect.Effect<AcpHeld, AgentUnavailable> =>
  Effect.tryPromise({
    try: async () => {
      const own = realpathSync(await mkdtemp(join(tmpdir(), "gram-held-")));
      const remove = () => rm(own, { recursive: true, force: true }).catch(() => undefined);
      try {
        const attached = join(o.tmpDir ?? own, "gram-attached");
        await mkdir(attached, { recursive: true, mode: 0o700 });
        const profile = join(own, "agent.md");
        await writeFile(profile, profileText(await skillsOf(o.cwd, { roots: [o.cwd] })), {
          mode: 0o600,
        });
        const home = env["GROK_HOME"] || join(env["HOME"] || homedir(), ".grok");
        const writes = [o.cwd, ...(o.tmpDir === undefined ? [] : [o.tmpDir])];
        const reads = [...writes, attached, ...keptOfSessionsIn(home, o.cwd)];
        const writing: HeldFolders = { roots: writes };
        const reading: HeldFolders = { roots: reads };
        const servers = [
          ...(o.mcp === undefined ? [] : [APP_TOOLS_SERVER_NAME]),
          ...(o.mcpServer === undefined ? [] : [o.mcpServer.name]),
        ];
        const told = settled();
        const connected = settled();
        let problem: string | undefined = heldToolsProblem(undefined, servers);
        const { additionalDirectories: _dirs, sharedMcpServers: _shared, ...rest } = o;
        return {
          options: { ...rest, browser: false },
          args: heldGrokArgs(profile, deniedRules(reads, writes)),
          env: gitRunsNothing(env),
          heard: (method: string, params: Json) => {
            if (method === "_x.ai/mcp_initialized") connected.resolve();
            const update = record(params["update"]);
            if (update["sessionUpdate"] !== "available_commands_update") return undefined;
            problem = heldToolsProblem(record(update["_meta"])["tools"], servers);
            told.resolve();
            return problem;
          },
          ready: async () => {
            await within(told.promise, waits.toolsMs ?? TOOLS_WITHIN_MS);
            if (problem !== undefined) return problem;
            if (servers.length > 0) await within(connected.promise, waits.mcpMs ?? MCP_WITHIN_MS);
            return problem;
          },
          modeId: "default",
          refuses: (call: Json, mode: PermissionMode) => {
            const name = grokToolName(call);
            const input = record(call["rawInput"]);
            const named = [
              ...records(call["locations"]).map((at) => at["path"]),
              ...PATH_KEYS.map((key) => input[key]),
            ].filter((path) => path !== undefined);
            if (WRITES.has(name))
              return (
                mode === "plan" ||
                named.length === 0 ||
                !named.every((path) => heldWrite(path, writing))
              );
            if (READS.has(name)) return !named.every((path) => heldRead(path, reading));
            if (name === "todo_write" || name === "search_tool") return false;
            const tool = text(input["tool_name"]) ?? name;
            return !servers.some((server) => tool.startsWith(`${server}__`));
          },
          allows: (call: Json, mode: PermissionMode, gate: OutwardGate | undefined) => {
            const tool = text(record(call["rawInput"])["tool_name"]);
            return (
              mode === "auto" &&
              gate === undefined &&
              grokToolName(call) === "use_tool" &&
              o.mcpServer !== undefined &&
              tool?.startsWith(`${o.mcpServer.name}__`) === true
            );
          },
          said: async (input: UserInput) => {
            const copies: Array<string> = [];
            const images: Array<NonNullable<UserInput["attachments"]>[number]> = [];
            for (const each of input.attachments ?? []) {
              if (each.mediaType?.startsWith("image/") === true) images.push(each);
              const path = join(attached, `${randomUUID().slice(0, 8)}-${basename(each.path)}`);
              await copyFile(each.path, path);
              copies.push(`- ${path}`);
            }
            const words = withoutOtherCommands(
              withoutOutsideMentions(input.text, reading),
              COMMANDS,
            );
            const { attachments: _attachments, ...said } = input;
            return {
              ...said,
              text:
                copies.length === 0
                  ? words
                  : `${words}\n\nFiles attached to this message, which you can read:\n${copies.join("\n")}`,
              ...(images.length === 0 ? {} : { attachments: images }),
            };
          },
          takes: (command: string) => COMMANDS.has(command),
          remove,
        };
      } catch (error) {
        await remove();
        throw error;
      }
    },
    catch: (error) =>
      new AgentUnavailable({
        agent: "grok",
        reason: "startup-failed",
        message: error instanceof Error ? error.message : String(error),
      }),
  });
