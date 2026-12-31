import type { AgentKind, ModelRef } from "@gram/contracts";

import { OFFERED_AGENTS, agentLabel } from "@/agents/agent-label";
import { ADMITTED_AGENTS } from "@/orchestration/admitted";

const HARNESS_NOTES: Partial<Record<AgentKind, readonly string[]>> = {
  codex: [
    "Uses your local Codex login without a gateway. Ask first and Ask before merging use Gram's own approval home, linked to your CLI login. Preparation must succeed before a gated session starts; existing sessions in your own CLI home need a fresh gated session.",
    "With pushes and merges set to Allow, and in plain threads, Auto is Codex's auto-review (Codex 0.166.0 or newer, your own login, not a gateway): Codex runs sandboxed with the network off, and a reviewer agent approves or denies each command the sandbox blocks, such as a commit, a gh call or an install; a denial goes back to the agent. For workers that must never wait on a review, set the worker mode to Allow all. Under Ask first and Ask before merging, on a gateway, or on an older Codex, Codex starts in Allow all instead, because auto-review would answer the outward gate in your place; the gate still asks.",
    "Known gap: a command typed into an interactive shell Codex opened is not asked about.",
    "After you change pushes and merges, a running Codex thread's prompt keeps describing the old level until its next fresh session; what it is actually asked about changes at once.",
    "Codex reports tokens, not cost.",
  ],
  antigravity: [
    "Uses your local Antigravity sign-in (`agy`), on a config folder of Gram's own: none of your own Antigravity settings, rules, hooks, MCP servers or plugins reach it.",
    "An approval card offers once, the only grant Antigravity gives over ACP. Under the outward gate its Auto asks about every command, and Gram lets through what the gate doesn't stop.",
    "It won't start in a folder whose repository carries Antigravity's own `.agents/hooks.json`, `.agents/mcp_config.json` or `.agents/plugins/`, which `agy` would run unasked; the thread fails with that reason.",
    "Antigravity reports tokens, not cost, and no plan quota.",
    "Works only with pushes and merges set to Allow: it can't enforce Gram's outward approval gate for actions through external connectors, so under Ask first or Ask before merging, or where the host's policy asks before actions leave the machine, a spawn on it gets the default model.",
    "Takes no messages mid-turn: one the orchestrator sends while it works waits for its next turn.",
  ],
  grok: [
    "Uses your local Grok Build login (`grok login`), in a home of Gram's own that shares only that sign-in: none of your own Grok config, MCP servers, plugins or hooks reach it.",
    "An approval card offers once, or for the session where Grok Build offers that; no grant outlasts the session. Under the outward gate it always asks, whatever the mode.",
    "Grok Build reports its tokens and a price it works out.",
    "Works only with pushes and merges set to Allow: it can't enforce Gram's outward approval gate for actions through external connectors.",
  ],
  opencode: [
    "Uses your own OpenCode config and sign-ins: its providers, MCP servers, plugins and rules all reach it. A repository's own `opencode.json` doesn't.",
    "A worker on it runs only with pushes and merges set to Allow, and starts in Allow all, since OpenCode has no Auto: under the outward gate it asks before a shell command, but a connector's call runs unasked.",
    "A worker on it isn't started in a workspace with a Connectors list, which can't narrow the MCP servers of your own OpenCode config.",
  ],
};

/** How a dream is held on each harness; shown with the harness notes and where a dream's model is picked. */
export const DREAM_HARNESS_NOTE =
  "Memory updates use bounded file tools on Claude: snapshot inputs are read-only, and only candidate output and notes are writable. This requires macOS or Linux with /usr/bin/python3 for directory-handle confinement. Claude native commands, network and subagents are disabled. On Codex, a memory update starts with normal Codex permissions: workspace-write sandbox and on-request approvals. Instructions guide snapshot reads and candidate writes, but native tools can access other permitted files. Review and Adopt apply candidates through Gram.";

const names = (agents: readonly AgentKind[], conjunction: "or" | "and") => {
  const named = agents.map(agentLabel);
  return named.length < 2
    ? named.join("")
    : `${named.slice(0, -1).join(", ")} ${conjunction} ${named.at(-1)}`;
};

/**
 * Said under the list whatever is in it: which agents take a role here (`orchestrators` and
 * `workers`), and that the rest run plain threads.
 */
export const harnessGeneralNote = (
  orchestrators: readonly AgentKind[] = ADMITTED_AGENTS,
  workers: readonly AgentKind[] = orchestrators,
): string => {
  const roles = [...new Set([...orchestrators, ...workers])];
  const workersOnly = roles.filter((agent) => !orchestrators.includes(agent));
  const plain = OFFERED_AGENTS.filter((agent) => !roles.includes(agent));
  const rest = plain.length === 0 ? "" : ` ${names(plain, "and")} run plain threads.`;
  const who =
    workersOnly.length === 0
      ? `Orchestrators and workers can run on ${names(roles, "or")}`
      : `Orchestrators can run on ${names(orchestrators, "or")}, and workers on ${names(workersOnly, "or")} too,`;
  return `${who} where the harness supports the role; memory updates on Claude Code or Codex.${rest}`;
};

/**
 * The harnesses worth explaining, each once: those in the worker models, then the kind of the
 * user's default model, which is what an orchestrator or a worker runs on when nothing says
 * otherwise. Only an agent `admitted` to a role here, since the notes are about taking one.
 */
export const harnessNotes = (
  models: readonly ModelRef[],
  defaultAgent?: AgentKind | undefined,
  admitted: readonly AgentKind[] = ADMITTED_AGENTS,
): readonly { readonly agent: AgentKind; readonly notes: readonly string[] }[] =>
  [
    ...new Set([
      ...models.map((model) => model.agent),
      ...(defaultAgent === undefined ? [] : [defaultAgent]),
    ]),
  ].flatMap((agent) => {
    const notes = HARNESS_NOTES[agent];
    return notes === undefined || !admitted.includes(agent) ? [] : [{ agent, notes }];
  });
