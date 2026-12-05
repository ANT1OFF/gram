import type { LaunchChecks, LaunchTool } from "@gram/contracts";

import { agentLabel } from "@/agents/agent-label";

/**
 * `ready` works; `attention` is installed but needs the user (a sign-in); `missing` is a tool
 * Gram leans on; `optional` is one only some threads need, so its absence isn't a problem.
 */
export type ToolState = "ready" | "attention" | "missing" | "optional";

export interface ToolRow {
  readonly tool: LaunchTool;
  readonly name: string;
  readonly state: ToolState;
  /** The version when ready, else what to do about it; `backticks` mark a command. */
  readonly detail: string;
  /** Where its install instructions are, for a tool that isn't installed. */
  readonly installUrl?: string;
  /** The command that installs it, for a tool that isn't installed, to copy. */
  readonly installCommand?: string;
}

const AGENTS: ReadonlySet<LaunchTool> = new Set([
  "claude",
  "codex",
  "antigravity",
  "grok",
  "opencode",
]);

const LISTED_WHEN_FOUND: ReadonlySet<LaunchTool> = new Set(["antigravity", "grok", "opencode"]);

const TOOLS: ReadonlyArray<Pick<ToolRow, "tool" | "name"> & { optional?: true }> = [
  { tool: "claude", name: agentLabel("claude") },
  { tool: "codex", name: agentLabel("codex") },
  { tool: "antigravity", name: agentLabel("antigravity") },
  { tool: "grok", name: agentLabel("grok") },
  { tool: "opencode", name: agentLabel("opencode") },
  { tool: "git", name: "git" },
  { tool: "gh", name: "GitHub CLI", optional: true },
];

const UNREAD_SIGN_IN: Partial<Record<LaunchTool, string>> = {
  antigravity: "Sign-in not checked: run `agy` to sign in.",
  grok: "Sign-in not checked: run `grok login` to sign in.",
  opencode: "Sign-in not checked: run `opencode auth login` to add a provider.",
};

const CLAUDE_ATTENTION: Partial<Record<LaunchChecks["claudeSignIn"], string>> = {
  notSignedIn: "Not signed in. Run `claude` in a terminal to sign in.",
  apiKey: "Using an API key. Run `claude` and sign in with your subscription.",
  thirdParty: "Set up for another API provider. Claude threads need your subscription sign-in.",
  unknown: "Couldn't verify your login. Run `claude auth status --json`, then re-check.",
};

const AGENT_INSTALL: Partial<Record<LaunchTool, { install: string; signIn: string }>> = {
  claude: { install: "npm i -g @anthropic-ai/claude-code", signIn: "claude" },
  codex: { install: "npm i -g @openai/codex", signIn: "codex login" },
};

const INSTALL_DOCS: Partial<Record<LaunchTool, string>> = {
  claude: "https://docs.claude.com/en/docs/claude-code/setup",
  codex: "https://github.com/openai/codex",
  git: "https://git-scm.com/downloads",
  gh: "https://cli.github.com",
};

const CODEX_ATTENTION = {
  notSignedIn: "Not signed in. Run `codex login` with your ChatGPT account, then re-check.",
  apiKey:
    "Using an API key, billed separately from your subscription. Run `codex login` to use ChatGPT.",
  unknown: "Couldn't verify your login. Run `codex login status`, then re-check.",
};

/**
 * The first-run tools check: Claude Code, Codex, git and the GitHub CLI, and Antigravity, Grok
 * Build and OpenCode where they're installed, read from the launch checks and never changed by
 * them. One agent alone is enough, so another one missing is `optional`; with none ready, Claude
 * Code and Codex say what to do. An agent whose sign-in Gram doesn't read is ready once installed:
 * it says how to sign in, and asks itself when a thread starts.
 */
export function toolRows(checks: LaunchChecks): ToolRow[] {
  const found = (tool: LaunchTool) => checks.tools.find((t) => t.tool === tool)?.found === true;
  const listed = TOOLS.filter((row) => !LISTED_WHEN_FOUND.has(row.tool) || found(row.tool));
  const rows = listed.map(({ optional, ...row }): ToolRow & { optional?: true } => {
    const check = checks.tools.find((t) => t.tool === row.tool);
    if (check?.found !== true) {
      const agent = AGENT_INSTALL[row.tool];
      const install = check?.upgradeCommand ?? agent?.install;
      const docs = INSTALL_DOCS[row.tool];
      return {
        ...row,
        ...(optional ? { optional } : {}),
        state: "missing",
        ...(docs === undefined ? {} : { installUrl: docs }),
        ...(install === undefined ? {} : { installCommand: install }),
        detail:
          install === undefined
            ? "Not found on your login-shell PATH."
            : `Install it with \`${install}\`${
                agent === undefined ? "" : `, sign in with \`${agent.signIn}\``
              }, then check again.`,
      };
    }
    const attention =
      row.tool === "claude"
        ? CLAUDE_ATTENTION[checks.claudeSignIn]
        : row.tool === "codex" && checks.codexSignIn !== "signedIn"
          ? CODEX_ATTENTION[checks.codexSignIn ?? "unknown"]
          : row.tool === "gh" && !checks.ghSignedIn
            ? "Not signed in. Run `gh auth login`."
            : undefined;
    return attention === undefined
      ? {
          ...row,
          state: "ready",
          detail:
            row.tool === "codex"
              ? `${check.version ?? "Found"}. Signed in using ChatGPT.`
              : UNREAD_SIGN_IN[row.tool] !== undefined
                ? `${check.version ?? "Found"}. ${UNREAD_SIGN_IN[row.tool]}`
                : (check.version ?? "Found"),
        }
      : { ...row, state: "attention", detail: attention };
  });
  const agentReady = rows.some((row) => AGENTS.has(row.tool) && row.state === "ready");
  return rows.map(({ optional, ...row }) =>
    row.state === "missing" && (optional === true || (agentReady && AGENTS.has(row.tool)))
      ? { ...row, state: "optional" }
      : row,
  );
}

/** Whether Gram can start work: git, and at least one agent signed in. */
export const canStart = (rows: readonly ToolRow[]): boolean =>
  rows.some((row) => AGENTS.has(row.tool) && row.state === "ready") &&
  rows.some((row) => row.tool === "git" && row.state === "ready");

/**
 * The words beside the first run's Open: the agents a new workspace runs on, each one ready, or,
 * with none ready, the one thing to do first. `ready` is false when Open would start nothing yet.
 */
export function runsWith(rows: readonly ToolRow[]): {
  readonly ready: boolean;
  readonly agents: readonly LaunchTool[];
  readonly words: string;
} {
  const agents = rows.filter((row) => AGENTS.has(row.tool));
  const ready = agents.filter((row) => row.state === "ready");
  const gitReady = rows.every((row) => row.tool !== "git" || row.state === "ready");
  const names = (list: readonly ToolRow[]) => list.map((row) => row.name).join(" or ");
  if (ready.length > 0) {
    const tools = ready.map((row) => row.tool);
    return gitReady
      ? { ready: true, agents: tools, words: `Runs with ${names(ready)}` }
      : { ready: false, agents: tools, words: `Runs with ${names(ready)} once git is installed` };
  }
  const signIn = agents.filter((row) => row.state === "attention");
  return signIn.length > 0
    ? { ready: false, agents: [], words: `Sign in to ${names(signIn)} to start` }
    : {
        ready: false,
        agents: [],
        words:
          agents.length > 1
            ? `Install ${names(agents)} to start: one is enough`
            : `Install ${names(agents)} to start`,
      };
}
