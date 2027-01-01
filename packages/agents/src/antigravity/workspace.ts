import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The folders Antigravity reads a workspace's own customizations from; it takes any of the four. */
export const CUSTOMIZATIONS_FOLDERS: ReadonlyArray<string> = [
  ".agents",
  ".agent",
  "_agents",
  "_agent",
];

/**
 * Those of them a change to which shows its card. Not the two without a dot, which a bare wildcard
 * matches: a change there only stops the session (`refuseCustomizations`).
 */
export const GUARDED_FOLDERS: ReadonlyArray<string> = [".agents", ".agent"];

/** What in such a folder, or in Antigravity's config folder, runs programs or names some that do. */
export const RUNNABLE_CUSTOMIZATIONS: ReadonlyArray<string> = [
  "hooks.json",
  "mcp_config.json",
  "plugins",
  "plugins.json",
  "sidecars",
  "sidecars.json",
  "agents.json",
];

const RUNNABLE = CUSTOMIZATIONS_FOLDERS.flatMap((folder) =>
  RUNNABLE_CUSTOMIZATIONS.map((name) => join(folder, name)),
);

/** Why Gram won't start Antigravity, or take a turn, where a folder has its own customizations. */
export const CUSTOMIZATIONS_REFUSAL =
  "This folder has its own Antigravity hooks, MCP servers, plugins or agents that bring some (.agents/…). Gram doesn't run a repository's agent customizations unasked: move them aside or use another agent for this folder.";

/** Whether something is at `path`, a link that leads nowhere included. */
export const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

const AGENT_FILE_MAX = 1_000_000;
const KEYS_THAT_RUN: ReadonlySet<string> = new Set(["hooks", "plugins", "mcpservers", "agents"]);

const harmlessKey = (line: string): boolean => {
  if (line.trim() === "" || /^(?:[ \t]|#|- )/.test(line)) return true;
  const key = /^([A-Za-z_][\w-]*)[ \t]*:(?:[ \t]|$)/.exec(line)?.[1];
  return key !== undefined && !KEYS_THAT_RUN.has(key.toLowerCase());
};

/**
 * Whether an agent file (one in `agents`, or an `agent.md` in a folder there) may name hooks, plugins, MCP servers or more agents, which
 * Antigravity loads for the helper it describes. Told from the top-level keys of its front matter,
 * read more strictly than YAML is: anything but plain `key:` lines counts, as a key can be quoted,
 * escaped or on one line with others.
 */
export const agentFileRuns = (content: string): boolean => {
  const opens = content.indexOf("---");
  if (opens < 0 || /[\p{L}\p{N}]/u.test(content.slice(0, opens))) return false;
  const lines = content.slice(opens).split("\n");
  const closes = lines.findIndex((line, at) => at > 0 && line.replace(/\r$/, "") === "---");
  if (closes < 0 || lines[0]?.trim() !== "---") return true;
  const keys = lines
    .slice(1, closes)
    .flatMap((line) => line.replace(/\r$/, "").split(/[\r\u0085\u2028\u2029]/));
  const first = keys.find((line) => line.trim() !== "" && !/^\s*#/.test(line));
  return (first !== undefined && /^(?:\s|- )/.test(first)) || !keys.every(harmlessKey);
};

const namesIn = (folder: string): ReadonlyArray<string> => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

const mayRun = (path: string): boolean => {
  try {
    const file = statSync(path);
    if (file.isDirectory()) return false;
    if (!file.isFile() || file.size > AGENT_FILE_MAX) return true;
    return agentFileRuns(readFileSync(path, "utf8"));
  } catch {
    return present(path);
  }
};

const runningAgents = (folder: string): ReadonlyArray<string> => {
  const agents = join(folder, "agents");
  return namesIn(agents)
    .flatMap((name) => [
      ...(/\.md$/i.test(name) ? [join(agents, name)] : []),
      ...namesIn(join(agents, name))
        .filter((inner) => /^agent\.md$/i.test(inner))
        .map((inner) => join(agents, name, inner)),
    ])
    .filter(mayRun);
};

const upToRepoRoot = (dir: string): ReadonlyArray<string> => {
  const chain: Array<string> = [];
  for (let at = dir, last = ""; at !== last; last = at, at = dirname(at)) chain.push(at);
  const root = chain.findLastIndex((at) => present(join(at, ".git")) || present(join(at, ".jj")));
  return root < 0 ? [dir] : chain.slice(0, root + 1);
};

const bothPaths = (dir: string): ReadonlyArray<string> => {
  const given = resolve(dir);
  try {
    return [given, realpathSync(given)];
  } catch {
    return [given];
  }
};

/**
 * The runnable customizations Antigravity would load for a session in `dirs`: in each and its
 * parents up to the outermost repository, as Antigravity passes over a marker that isn't a real
 * one, and over a Git root inside a Jujutsu one.
 */
export const workspaceCustomizations = (dirs: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(dirs.flatMap(bothPaths).flatMap(upToRepoRoot))].flatMap((dir) => [
    ...RUNNABLE.map((path) => join(dir, path)).filter(present),
    ...CUSTOMIZATIONS_FOLDERS.flatMap((folder) => runningAgents(join(dir, folder))),
  ]);

/** `CUSTOMIZATIONS_REFUSAL` when `dirs` hold runnable customizations, naming them. */
export const refuseCustomizations = (dirs: ReadonlyArray<string>): string | undefined => {
  const found = workspaceCustomizations(dirs);
  return found.length === 0 ? undefined : `${CUSTOMIZATIONS_REFUSAL} Found: ${found.join(", ")}.`;
};
