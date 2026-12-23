import { realPathOrOwned } from "@gram/git";
import { join, resolve } from "node:path";
import { AgentUnavailable } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { stringify } from "smol-toml";
import { envWithout, type Kept, resetOwnedHome } from "./owned-home.ts";

const COMPAT_CELLS = ["skills", "rules", "agents", "mcps", "hooks"] as const;

/** The folder in Gram's data folder that Gram's Grok Build runs in as its home. */
export const GROK_OWNED_HOME = "grok-owned-home";

/** Gram's Grok Build home, in `dataDir`. */
export const grokOwnedHome = (dataDir: string): string => resolve(dataDir, GROK_OWNED_HOME);

/**
 * What Gram's Grok Build home keeps from one start to the next, by path inside it (`*` matches
 * any part of a name): the login file (`auth.json`, the link to the person's own or a login Grok
 * refreshed in its place); each session's own folder, the long folder names' `.cwd` and the
 * session index, which resume and `session/list` read; the worktrees Grok's subagents may hold
 * work in, and their registry; its agent id, logs and lock files. Not kept: a session's
 * `resume_status.json` and `resources_state.json`, which restore the loops it scheduled; remembered
 * "always allow" grants (`sessions/<project>/permission*.toml`), memory, and every setting, rule,
 * hook, skill, plugin, server, policy or trust record, which a session could have written.
 */
export const KEPT_GROK_STATE: Readonly<Record<string, Kept>> = {
  ".grok/auth.json": "login",
  ".grok/sessions/*/*": "folder",
  ".grok/sessions/*/*/resume_status.json": "drop",
  ".grok/sessions/*/*/resources_state.json": "drop",
  ".grok/sessions/*/.cwd": "file",
  ".grok/sessions/session_search.sqlite*": "file",
  ".grok/worktrees": "folder",
  ".grok/worktree_pool": "folder",
  ".grok/workspaces": "folder",
  ".grok/worktrees.db*": "file",
  ".grok/agent_id": "file",
  ".grok/logs": "folder",
  ".grok/*.lock": "file",
};

/**
 * Environment names that would put the person's own configuration back into Gram's Grok: config
 * overlays, the per-vendor compatibility switches, Claude Code's relocated home, and the switch
 * that turns folder trust off, which would run a repository's own hooks and MCP servers unasked,
 * and the switches that would turn memory or remembered approvals back on.
 */
export const isInheritedGrokConfig = (name: string): boolean =>
  name === "GROK_CONFIG" ||
  name === "GROK_CONFIG_PATH" ||
  name === "CLAUDE_CONFIG_DIR" ||
  name === "GROK_FOLDER_TRUST" ||
  name === "GROK_MEMORY" ||
  name === "GROK_REMEMBER_TOOL_APPROVALS" ||
  /^GROK_(CLAUDE|CURSOR|CODEX)_[A-Z_]+_ENABLED$/.test(name);

const CONFIG_FOLDERS_IN_A_HOME = [
  ".claude",
  ".cursor",
  ".codex",
  ".agents",
  ".config",
  ".gemini",
  ".grok/hooks",
  ".grok/skills",
  ".grok/plugins",
  ".grok/installed-plugins",
  ".grok/plugin-data",
  ".grok/marketplace-cache",
  ".grok/agents",
  ".grok/roles",
  ".grok/rules",
  ".grok/workflows",
  ".grok/personas",
  ".grok/bundled",
  ".grok/memory",
  ".grok/memory-v2",
  ".grok/extensions",
  ".grok/sessions",
  ".grok/bin",
  ".grok/vendor",
  ".grok/downloads",
  ".grok/daemon",
  ".grok/logs",
  ".grok/docs",
  ".grok/cache",
];

/**
 * Grok's rules refusing its agent any change to Gram's Grok home at `home`: every file in the home
 * and in its `.grok`, and every folder Grok or the agents it reads take configuration from. Grok's
 * subagent worktrees (`.grok/worktrees`, `worktree_pool`, `workspaces`) stay open to it. A folder
 * no rule names is still emptied at the next start.
 */
export const grokHomeDenials = (home: string): ReadonlyArray<string> => {
  const at = home.replaceAll("\\", "/");
  return [
    `Edit(${at}/*)`,
    `Edit(${at}/.grok/*)`,
    ...CONFIG_FOLDERS_IN_A_HOME.map((folder) => `Edit(${at}/${folder}/**)`),
  ];
};

/**
 * The configuration Gram's Grok runs on, and nothing of the person's beside it. It remembers no
 * approval past its process and keeps no memory, its agent may change nothing in Gram's home for
 * it (`ownedHomes`, each spelling of that folder) in any mode, and the commands it runs aren't told
 * where that home is.
 */
export const ownedGrokConfig = (
  realHome: string,
  claudeConfigDir?: string,
  ownedHomes: ReadonlyArray<string> = [],
) => ({
  cli: { auto_update: false },
  ui: { remember_tool_approvals: false },
  memory: { enabled: false },
  memory_v2: { enabled: false },
  permission: { deny: ownedHomes.flatMap(grokHomeDenials) },
  compat: {
    claude: Object.fromEntries(COMPAT_CELLS.map((cell) => [cell, false])),
    cursor: Object.fromEntries(COMPAT_CELLS.map((cell) => [cell, false])),
    codex: { skills: false, hooks: false },
  },
  toolset: { bash: { login_shell_capture: false } },
  shell_environment_policy: {
    exclude: ["GROK_HOME"],
    set: {
      HOME: realHome,
      ...(claudeConfigDir === undefined ? {} : { CLAUDE_CONFIG_DIR: claudeConfigDir }),
    },
  },
});

/**
 * Grok Build reads the person's Claude Code and Cursor settings, MCP servers, plugins, hooks and
 * allow rules from their home, and its own from `~/.grok`. Gram runs it in a home of its own whose
 * `.grok` shares only the login file, by path: never read, copied or refreshed by Gram. At each
 * start Gram empties that home of all but the sessions and the CLI's own bookkeeping
 * (`KEPT_GROK_STATE`) before writing its configuration again, so what a session wrote there (a
 * hook, a skill, an allow rule, a grant, a memory) never reaches the next one. Commands the agent
 * runs still see the person's `HOME`. Returns the environment to start Grok with, or fails
 * with Grok's own `AgentUnavailable`, which refuses only its start, list or read.
 */
export const prepareOwnedGrokHome = (
  dataDir: string,
  home: string,
  env: Readonly<Record<string, string>>,
): Effect.Effect<Record<string, string>, AgentUnavailable> =>
  Effect.tryPromise({
    try: async () => {
      const realHome = env["HOME"] ?? home;
      const source = resolve(env["GROK_HOME"] ?? join(realHome, ".grok"));
      const target = grokOwnedHome(dataDir);
      const grokHome = join(target, ".grok");
      await resetOwnedHome(
        {
          data: dataDir,
          home: GROK_OWNED_HOME,
          config: ".grok",
          sweep: { in: "home", kept: KEPT_GROK_STATE },
          login: { name: "auth.json", target: join(source, "auth.json") },
          files: [
            {
              rel: "config.toml",
              content: stringify(
                ownedGrokConfig(realHome, env["CLAUDE_CONFIG_DIR"], [
                  ...new Set([target, await realPathOrOwned(target)]),
                ]),
              ),
            },
          ],
        },
        source,
      );
      return { ...envWithout(env, isInheritedGrokConfig), HOME: target, GROK_HOME: grokHome };
    },
    catch: (error) =>
      new AgentUnavailable({
        agent: "grok",
        message: `Gram could not prepare its Grok Build home (${error instanceof Error ? error.message : String(error)}). Check the Gram data directory and ~/.grok.`,
      }),
  });
