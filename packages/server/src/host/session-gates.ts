import { type AgentKind, runsWithoutCommands, type UserInput } from "@gram/contracts";
import {
  type HostFeature,
  type HostHello,
  type HostSessionOpen,
  hostServes,
} from "@gram/contracts/host";

/**
 * Why a session isn't opened on a host that doesn't name `browser-policy`: it would drop the
 * session's `browser` and run the CLI's own default, which may turn Claude in Chrome on.
 */
export const HOST_BROWSER_POLICY_MISSING =
  "Its gram-host is older than this Gram and can't keep Claude in Chrome off. Update Gram there (Settings → Machines), then try again.";

/** Why a memory update isn't opened on a host that doesn't name `dream-sessions`. */
export const HOST_DREAMS_MISSING =
  "Its gram-host is older than this Gram and doesn't run memory updates. Update Gram there (Settings → Machines), then try again.";

/** Why a side chat isn't opened on a host that doesn't name `read-only-sessions`. */
export const HOST_SIDE_CHATS_MISSING =
  "Its gram-host is older than this Gram and doesn't run side chats. Update Gram there (Settings → Machines), then try again.";

/** Why a session that runs no commands isn't opened on a host that doesn't name `no-command-sessions`. */
export const HOST_NO_COMMANDS_MISSING =
  "Its gram-host is older than this Gram and can't keep a session from running commands. Update Gram there (Settings → Machines), then try again.";

/** Why a session that may run commands isn't opened on a host that names `runs-no-commands`. */
export const HOST_RUNS_NO_COMMANDS =
  "This machine runs no commands (GRAM_HOST_COMMANDS=none): it takes only threads whose profile says they run none. Pick another machine.";

/**
 * Whether a host that runs no commands may open `request`: one held to none, or a side chat of
 * Claude Code's, which only reads.
 */
export const holdsNoCommands = (request: HostSessionOpen): boolean =>
  request.dreamFilesOnly !== true &&
  runsWithoutCommands(request.agent) &&
  (request.commands === "none" || (request.readOnly === true && request.agent === "claude"));

/** Why a Codex session isn't opened on a host that doesn't name `agent-codex`. */
export const HOST_CODEX_MISSING =
  "Its gram-host is older than this Gram and doesn't run Codex sessions. Update Gram there (Settings → Machines), then try again.";

/** Why an OpenCode session isn't opened on a host that doesn't name `agent-opencode-sessions`. */
export const HOST_OPENCODE_SESSIONS_MISSING =
  "Its gram-host is older than this Gram and doesn't run OpenCode sessions. Update Gram there (Settings → Machines), then try again.";

/** Why an OpenCode session that must be held isn't opened on a host without `agent-opencode-gate`. */
export const HOST_OPENCODE_GATE_MISSING =
  "Its gram-host is older than this Gram and can't make OpenCode ask before it acts. Update Gram there (Settings → Machines), then try again.";

/** Why an Antigravity session that must be held isn't opened on a host without `agent-antigravity-gate`. */
export const HOST_ANTIGRAVITY_GATE_MISSING =
  "Its gram-host is older than this Gram and can't make Antigravity ask before it acts. Update Gram there (Settings → Machines), then try again.";

const heldAntigravity = (request: HostSessionOpen): boolean =>
  request.agent === "antigravity" &&
  ((request.outwardGate !== undefined && request.outwardGate !== false) ||
    request.gateConnectors === true ||
    request.outwardLog !== undefined);

const heldOpenCode = (request: HostSessionOpen): boolean =>
  request.agent === "opencode" &&
  ((request.outwardGate !== undefined && request.outwardGate !== false) ||
    request.gateConnectors === true ||
    request.outwardLog !== undefined ||
    request.readOnly === true ||
    request.mcpAllowlist !== undefined ||
    (request.mcpDenylist ?? []).length > 0);

/** Why an OpenCode session isn't branched or taken back on a host without `agent-opencode-gate`. */
export const HOST_OPENCODE_HISTORY_MISSING =
  "Its gram-host is older than this Gram and can't branch or go back in OpenCode. Update Gram there (Settings → Machines), then try again.";

/** Why a Grok Build session isn't opened on a host that doesn't name `agent-grok`. */
export const HOST_GROK_MISSING =
  "Its gram-host doesn't run Grok Build sessions: it is older than this Gram, or has no Grok Build. Update Gram there (Settings → Machines), then try again.";

/** Why an Antigravity session isn't opened on a host that doesn't name `agent-antigravity`. */
export const HOST_ANTIGRAVITY_MISSING =
  "Its gram-host doesn't run Antigravity sessions: it is older than this Gram, or has no Antigravity CLI. Update Gram there (Settings → Machines), then try again.";

/** Why no GitHub Copilot session is opened anywhere: threads made when Gram ran it are still read. */
export const COPILOT_REMOVED =
  "Gram no longer runs GitHub Copilot. This conversation stays readable: move it to another agent to go on.";

const AGENT_FEATURES: Partial<Record<AgentKind, HostFeature>> = {
  opencode: "agent-opencode",
  grok: "agent-grok",
  antigravity: "agent-antigravity",
  copilot: "agent-copilot",
};

/** Whether the host that said `hello` knows `agent`, so it may be sent that agent's calls. */
export const hostKnowsAgent = (
  hello: Pick<HostHello, "capabilities" | "features">,
  agent: AgentKind,
): boolean => {
  const feature = AGENT_FEATURES[agent];
  return feature === undefined || hostServes(hello, feature);
};

/** Why an OpenCode session isn't opened on a host that doesn't name `agent-opencode`. */
export const HOST_OPENCODE_MISSING =
  "Its gram-host is older than this Gram and doesn't know OpenCode. Update Gram there (Settings → Machines), then try again.";

/**
 * `input` as a host that doesn't know OpenCode can read it: an orchestration digest names each
 * worker's agent, and an OpenCode worker's is left out, as a ledger from before agents were named.
 */
export const withoutOpenCodeAgents = (input: UserInput): UserInput =>
  withoutAgents(input, "opencode");

/**
 * `input` with `agent`'s workers named by no agent, and its limits left out of the budget, for a
 * host that doesn't know that kind (a Copilot limit's `monthly` window is new with it).
 */
export const withoutAgents = (input: UserInput, agent: AgentKind): UserInput => {
  const notice = input.notice;
  if (notice?.kind !== "orchestration") return input;
  const limits = notice.budget.limits;
  const namesAgent = notice.features.some((f) => f.workers.some((w) => w.agent === agent));
  const limitsAgent = limits?.some((limit) => limit.agent === agent) === true;
  if (!namesAgent && !limitsAgent) return input;
  return {
    ...input,
    notice: {
      ...notice,
      ...(limits !== undefined && limitsAgent
        ? { budget: { ...notice.budget, limits: limits.filter((limit) => limit.agent !== agent) } }
        : {}),
      features: notice.features.map((feature) => ({
        ...feature,
        workers: feature.workers.map((worker) => {
          if (worker.agent !== agent) return worker;
          const { agent: _agent, ...rest } = worker;
          return rest;
        }),
      })),
    },
  };
};

/**
 * Why `request` isn't opened on the host that said `hello`, whoever routed it there: it can't hold
 * the browser off, can't hold it to no commands, runs none itself, or doesn't run the agent or a
 * memory update. `undefined` when it can open it.
 */
export const openRefusal = (
  hello: Pick<HostHello, "capabilities" | "features">,
  request: HostSessionOpen,
): string | undefined => {
  if (!hostServes(hello, "browser-policy")) return HOST_BROWSER_POLICY_MISSING;
  if (request.agent === "opencode" && !hostServes(hello, "agent-opencode"))
    return HOST_OPENCODE_MISSING;
  if (request.agent === "codex" && !hostServes(hello, "agent-codex")) return HOST_CODEX_MISSING;
  if (request.agent === "opencode" && !hostServes(hello, "agent-opencode-sessions"))
    return HOST_OPENCODE_SESSIONS_MISSING;
  if (heldOpenCode(request) && !hostServes(hello, "agent-opencode-gate"))
    return HOST_OPENCODE_GATE_MISSING;
  if (
    request.agent === "opencode" &&
    (request.fork === true || request.resumeAt !== undefined) &&
    !hostServes(hello, "agent-opencode-gate")
  )
    return HOST_OPENCODE_HISTORY_MISSING;
  if (request.agent === "grok" && !hostServes(hello, "agent-grok")) return HOST_GROK_MISSING;
  if (request.agent === "antigravity" && !hostServes(hello, "agent-antigravity"))
    return HOST_ANTIGRAVITY_MISSING;
  if (heldAntigravity(request) && !hostServes(hello, "agent-antigravity-gate"))
    return HOST_ANTIGRAVITY_GATE_MISSING;
  if (request.agent === "copilot") return COPILOT_REMOVED;
  if (
    (request.dreamFilesOnly === true || request.audience === "dream") &&
    !hostServes(hello, "dream-sessions")
  )
    return HOST_DREAMS_MISSING;
  if (request.readOnly === true && !hostServes(hello, "read-only-sessions"))
    return HOST_SIDE_CHATS_MISSING;
  if (request.commands === "none" && !hostServes(hello, "no-command-sessions"))
    return HOST_NO_COMMANDS_MISSING;
  if (hostServes(hello, "runs-no-commands") && !holdsNoCommands(request))
    return HOST_RUNS_NO_COMMANDS;
  return undefined;
};

/** `input` as the host that said `hello` can read it, its unknown agents' workers left unnamed. */
export const readableBy =
  (hello: Pick<HostHello, "capabilities" | "features">) =>
  (input: UserInput): UserInput => {
    let known = input;
    for (const agent of ["opencode", "grok", "antigravity", "copilot"] as const)
      if (!hostKnowsAgent(hello, agent)) known = withoutAgents(known, agent);
    return known;
  };
