import type { AgentSessionSummary, SessionTranscriptMessage } from "@gram/contracts";
import type { SessionEvent, SessionMetadata } from "@microsoft/copilot-sdk";

import { previewLine } from "../session-preview.ts";
import { cutToolText } from "../transcript-text.ts";
import { copilotToolName } from "./mapper.ts";

const textOf = (value: unknown): string | undefined => {
  if (value === undefined || value === null) return undefined;
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  return raw === undefined || raw === "" ? undefined : cutToolText(raw);
};

const atOf = (event: SessionEvent): number | undefined => {
  const at = Date.parse(event.timestamp);
  return Number.isFinite(at) ? at : undefined;
};

/**
 * A past Copilot session's main conversation, oldest first, from its persisted events: what the
 * person sent and what Copilot replied, each reply with the tool calls made before it, cut to a
 * readable size. A sub-agent's events (`agentId`) are left out, as are events a replay checkpoint
 * recorded again.
 */
export const transcriptOf = (
  events: ReadonlyArray<SessionEvent>,
): ReadonlyArray<SessionTranscriptMessage> => {
  const messages: Array<SessionTranscriptMessage> = [];
  const calls = new Map<string, { name: string; input?: string; output?: string }>();
  let tools: Array<{ name: string; input?: string; output?: string }> = [];
  for (const event of events) {
    const envelope = event as { readonly agentId?: string; readonly checkpoint?: boolean };
    if (envelope.agentId !== undefined || envelope.checkpoint === true) continue;
    const at = atOf(event);
    const stamped = at === undefined ? {} : { at };
    switch (event.type) {
      case "user.message":
        if (event.data.parentAgentTaskId !== undefined) break;
        messages.push({ role: "user", text: event.data.content, ...stamped });
        break;
      case "tool.execution_start": {
        const input = textOf(event.data.arguments);
        const call = {
          name: copilotToolName(event.data),
          ...(input === undefined ? {} : { input }),
        };
        calls.set(event.data.toolCallId, call);
        tools.push(call);
        break;
      }
      case "tool.execution_complete": {
        const call = calls.get(event.data.toolCallId);
        const output = textOf(
          event.data.success ? event.data.result?.content : event.data.error?.message,
        );
        if (call !== undefined && output !== undefined) call.output = output;
        break;
      }
      case "assistant.message":
        if (event.data.content.trim() === "" && tools.length === 0) break;
        messages.push({
          role: "assistant",
          text: event.data.content,
          ...(tools.length === 0 ? {} : { tools: tools.map((tool) => ({ ...tool })) }),
          ...stamped,
        });
        tools = [];
        break;
      default:
        break;
    }
  }
  return messages;
};

/**
 * A past session as Gram's resume list shows it, when it was run in `cwd`: Copilot's summary as its
 * title, else its id.
 */
export const summaryOf = (
  session: SessionMetadata,
  cwd: string,
): AgentSessionSummary | undefined => {
  if (session.isRemote || session.context?.workingDirectory !== cwd) return undefined;
  const title = previewLine(session.summary) ?? `Copilot session ${session.sessionId.slice(0, 8)}`;
  const updated = new Date(session.modifiedTime).getTime();
  return {
    agentSessionId: session.sessionId,
    title,
    updatedAt: Number.isFinite(updated) ? updated : 0,
    cwd,
    ...(session.context.branch === undefined ? {} : { gitBranch: session.context.branch }),
  };
};
