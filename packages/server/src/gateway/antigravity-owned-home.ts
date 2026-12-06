import { join, resolve } from "node:path";
import { AgentUnavailable } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { envWithout, type Kept, resetOwnedHome } from "./owned-home.ts";

/** The folder in Gram's data folder that Gram's Antigravity keeps its config and sessions in. */
export const ANTIGRAVITY_OWNED_HOME = "antigravity-owned-home";

/** Gram's Antigravity config folder (`agy acp --gemini-dir`), in `dataDir`. */
export const antigravityGeminiDir = (dataDir: string): string =>
  join(resolve(dataDir, ANTIGRAVITY_OWNED_HOME), ".gemini");

/**
 * Environment names that would put the person's own configuration back into Gram's Antigravity:
 * a config folder of their choosing, permission grants handed down, and a plugin shim folder.
 */
export const isInheritedAntigravityConfig = (name: string): boolean =>
  name === "ANTIGRAVITY_CONFIG_REL_DIR" ||
  name === "ANTIGRAVITY_PERM_GRANTS" ||
  name === "ANTIGRAVITY_PLUGIN_SHIM_DIR";

/**
 * The settings Gram's Antigravity runs on: it asks before write, shell, web and MCP tools (Gram
 * answers what its mode lets through), stays in the workspace, and has no permission rules, hooks
 * or servers of the person's.
 */
export const ownedAntigravitySettings = () => ({
  agentMode: "",
  toolPermission: "request-review",
  allowNonWorkspaceAccess: false,
  artifactReviewPolicy: "asks-for-review",
  notifications: false,
  showTips: false,
  showFeedbackSurvey: false,
});

/**
 * What Gram's Antigravity config folder keeps from one start to the next, by path inside it: the
 * sessions Gram resumes (each conversation, its artifacts, and the index `session/list` reads); the
 * CLI's sign-in: the method it recorded (whether it signs in with Google or a `GEMINI_API_KEY` in
 * its environment) and, on a machine without an OS keyring, its Google token, which Gram never
 * reads (each kept as a regular file with no other name, never a link); the CLI's installation id;
 * and its logs and crash reports, which it only writes. None of these is read as settings,
 * permission rules, hooks, servers, plugins, skills or rules. A session can swap the token for
 * another account's: the next session then runs as that account, with what it may do unchanged.
 */
export const KEPT_ANTIGRAVITY_STATE: Readonly<Record<string, Kept>> = {
  "antigravity-cli/conversations": "folder",
  "antigravity-cli/brain": "folder",
  "antigravity-cli/conversation_summaries.db": "file",
  "antigravity-cli/conversation_summaries.db-wal": "file",
  "antigravity-cli/conversation_summaries.db-shm": "file",
  "antigravity-cli/conversation_summaries.db-journal": "file",
  "antigravity-cli/cache/acp-auth-state.json": "file",
  "antigravity-cli/antigravity-oauth-token": "file",
  "antigravity-cli/installation_id": "file",
  "antigravity-cli/log": "folder",
  "antigravity-cli/crashes": "folder",
};

/**
 * Antigravity reads the person's settings, permission rules, hooks, MCP servers, plugins, skills
 * and global rules from `~/.gemini`. Gram runs it on a config folder of its own
 * (`antigravityGeminiDir`), and at each start empties it of all but the sessions and the CLI's own
 * bookkeeping (`KEPT_ANTIGRAVITY_STATE`) before writing the settings Gram runs it on, so what a
 * session wrote there (a server, a hook, a plugin, a rule, a setting) never reaches the next one;
 * the CLI rebuilds its own state, its built-in skills included, as on a first start. Its sign-in
 * stays in the OS keyring, or without one in the token file it keeps there, neither of which Gram
 * reads. `HOME` stays the person's, so the commands the
 * agent runs see it. Returns the environment to start Antigravity with, or fails
 * with Antigravity's own `AgentUnavailable`, which refuses only its start, list or read.
 */
export const prepareOwnedAntigravityHome = (
  dataDir: string,
  home: string,
  env: Readonly<Record<string, string>>,
): Effect.Effect<Record<string, string>, AgentUnavailable> =>
  Effect.tryPromise({
    try: async () => {
      const realHome = env["HOME"] ?? home;
      await resetOwnedHome(
        {
          data: dataDir,
          home: ANTIGRAVITY_OWNED_HOME,
          config: ".gemini",
          sweep: { in: "config", kept: KEPT_ANTIGRAVITY_STATE },
          files: [
            {
              rel: "antigravity-cli/settings.json",
              content: `${JSON.stringify(ownedAntigravitySettings(), null, 2)}\n`,
            },
            {
              rel: "config/mcp_config.json",
              content: `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`,
            },
          ],
        },
        resolve(realHome, ".gemini"),
      );
      return envWithout(env, isInheritedAntigravityConfig);
    },
    catch: (error) =>
      new AgentUnavailable({
        agent: "antigravity",
        message: `Gram could not prepare its Antigravity home (${error instanceof Error ? error.message : String(error)}). Check the Gram data directory and ~/.gemini.`,
      }),
  });
