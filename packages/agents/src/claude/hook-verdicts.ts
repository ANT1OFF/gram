import { PAUSE_STOP_TEXT } from "../pause.ts";

/** Why a call is refused while the tool gate is closed (`AgentSession.closeToolGate`). */
export const TOOL_GATE_REASON = PAUSE_STOP_TEXT;

export const askFirst = (reason: string) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "ask" as const,
    permissionDecisionReason: reason,
  },
});

export const APP_TOOL_ALLOWED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "allow" as const,
    permissionDecisionReason: "Gram's approval gate decides about its own tools.",
  },
};

export const HELD_READ_ALLOWED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "allow" as const,
    permissionDecisionReason: "It only reads what this thread may read.",
  },
};

export const SUBAGENT_DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason:
      "Only the main agent calls this tool. Return your result to the agent that started you.",
  },
};

export const offSiteDenied = (address: string, sites: ReadonlyArray<string>) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: `The user limits this browser to ${sites.join(", ")}, and ${address} is not on that list. Ask them to add the site in Settings if the task needs it.`,
  },
});

export const PEER_DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason:
      "Gram routes messages between sessions. Use its own messaging tools instead.",
  },
};

export const GATE_CLOSED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: TOOL_GATE_REASON,
  },
};
