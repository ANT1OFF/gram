import {
  fieldsOf,
  type AgentEvent,
  type ApprovalRequest,
  type GramUIMessageChunk,
  type MessageId,
  type PendingRequest,
  type TokenUsage,
} from "@gram/contracts";
import type { SessionEvent } from "@microsoft/copilot-sdk";

const TOOL_FLAGS = { providerExecuted: true, dynamic: true } as const;

const sum = (a: number | undefined, b: number | undefined) =>
  a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);

interface Turn {
  readonly messageId: MessageId;
  stepOpen: boolean;
  part: { readonly id: string; readonly kind: "text" | "reasoning" } | undefined;
  parts: number;
  readonly tools: Map<string, boolean>;
  readonly streamedMessageIds: Set<string>;
  error: string | undefined;
}

/** An MCP tool as every agent's calls name it; the SDK joins the server and the tool with a dash. */
export const copilotToolName = (data: {
  readonly toolName: string;
  readonly mcpConfigServerName?: string;
  readonly mcpServerName?: string;
  readonly mcpToolName?: string;
}): string => {
  const server = data.mcpConfigServerName ?? data.mcpServerName;
  return server === undefined || data.mcpToolName === undefined
    ? data.toolName
    : `mcp__${server}__${data.mcpToolName}`;
};

const unwrappedInput = (request: ApprovalRequest): unknown =>
  request.toolName.startsWith("mcp__")
    ? (fieldsOf(request.input).get("arguments") ?? {})
    : request.input;

export interface CopilotMapper {
  /** One of the session's events, as the SDK hands it over. */
  event(event: SessionEvent): ReadonlyArray<AgentEvent>;
  /** A turn Gram started with `send`. */
  started(): ReadonlyArray<AgentEvent>;
  /** An approval, question or plan card the runtime asked for, under the turn. */
  approval(request: PendingRequest): ReadonlyArray<AgentEvent>;
  /** The card was answered, by a person or by Gram. */
  resolved(request: PendingRequest["id"]): ReadonlyArray<AgentEvent>;
  /** The runtime went away: the turn's open calls fail and its message finishes, with no turn end. */
  exited(): ReadonlyArray<AgentEvent>;
  /** Whether a turn is under way. */
  readonly running: () => boolean;
}

/**
 * The runtime's session events as Gram's: one assistant message per turn, with its reasoning and
 * text as parts and its tool calls as cards; the turn ends at `session.idle`, or at
 * `session.error`. Usage is the turn's tokens summed over its model calls, with the latest prompt
 * size for the context meter. No price: the runtime's `cost` is a premium-request multiplier, not
 * money.
 */
export const makeCopilotMapper = (options: {
  readonly sessionId: string;
  readonly newMessageId: () => MessageId;
}): CopilotMapper => {
  let turn: Turn | undefined;
  let usage: TokenUsage | undefined;
  let contextTokens: number | undefined;
  let contextWindow: number | undefined;
  const asked = new Set<PendingRequest["id"]>();

  const chunk = (t: Turn, c: GramUIMessageChunk): AgentEvent => ({
    type: "chunk",
    messageId: t.messageId,
    chunk: c,
  });

  const ensureTurn = (out: Array<AgentEvent>): Turn => {
    if (turn !== undefined) return turn;
    const t: Turn = {
      messageId: options.newMessageId(),
      stepOpen: false,
      part: undefined,
      parts: 0,
      tools: new Map(),
      streamedMessageIds: new Set(),
      error: undefined,
    };
    turn = t;
    out.push({ type: "status", status: "running" });
    out.push(
      chunk(t, {
        type: "start",
        messageId: t.messageId,
        messageMetadata: { agentSessionId: options.sessionId },
      }),
    );
    return t;
  };

  const startStep = (t: Turn, out: Array<AgentEvent>) => {
    if (t.stepOpen) return;
    t.stepOpen = true;
    out.push(chunk(t, { type: "start-step" }));
  };

  const endPart = (t: Turn, out: Array<AgentEvent>) => {
    const part = t.part;
    if (part === undefined) return;
    t.part = undefined;
    out.push(
      chunk(
        t,
        part.kind === "text"
          ? { type: "text-end", id: part.id }
          : { type: "reasoning-end", id: part.id },
      ),
    );
  };

  const endStep = (t: Turn, out: Array<AgentEvent>) => {
    if (!t.stepOpen) return;
    endPart(t, out);
    t.stepOpen = false;
    out.push(chunk(t, { type: "finish-step" }));
  };

  const append = (kind: "text" | "reasoning", delta: string, out: Array<AgentEvent>) => {
    if (delta === "") return;
    const t = ensureTurn(out);
    startStep(t, out);
    if (t.part?.kind !== kind) {
      endPart(t, out);
      const id = `${kind}-${++t.parts}`;
      t.part = { id, kind };
      out.push(
        chunk(t, kind === "text" ? { type: "text-start", id } : { type: "reasoning-start", id }),
      );
    }
    const id = t.part.id;
    out.push(
      chunk(
        t,
        kind === "text"
          ? { type: "text-delta", id, delta }
          : { type: "reasoning-delta", id, delta },
      ),
    );
  };

  const openTool = (id: string, name: string, input: unknown, out: Array<AgentEvent>) => {
    const t = ensureTurn(out);
    if (t.tools.has(id)) return;
    startStep(t, out);
    endPart(t, out);
    t.tools.set(id, false);
    out.push(chunk(t, { type: "tool-input-start", toolCallId: id, toolName: name, ...TOOL_FLAGS }));
    out.push(
      chunk(t, {
        type: "tool-input-available",
        toolCallId: id,
        toolName: name,
        input: input ?? {},
        ...TOOL_FLAGS,
      }),
    );
  };

  const closeTool = (id: string, output: string, failed: boolean, out: Array<AgentEvent>) => {
    const t = turn;
    if (t === undefined || t.tools.get(id) !== false) return;
    t.tools.set(id, true);
    out.push(
      chunk(
        t,
        failed
          ? {
              type: "tool-output-error",
              toolCallId: id,
              errorText: output === "" ? "The tool failed" : output,
              ...TOOL_FLAGS,
            }
          : { type: "tool-output-available", toolCallId: id, output, ...TOOL_FLAGS },
      ),
    );
  };

  const addUsage = (data: Extract<SessionEvent, { type: "assistant.usage" }>["data"]) => {
    const before = usage ?? { inputTokens: 0, outputTokens: 0 };
    const cacheRead = sum(before.cacheReadTokens, data.cacheReadTokens);
    const cacheWrite = sum(before.cacheWriteTokens, data.cacheWriteTokens);
    const reasoning = sum(before.reasoningTokens, data.reasoningTokens);
    usage = {
      inputTokens: before.inputTokens + (data.inputTokens ?? 0),
      outputTokens: before.outputTokens + (data.outputTokens ?? 0),
      ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
      ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
      ...(reasoning === undefined ? {} : { reasoningTokens: reasoning }),
    };
  };

  const flush = (out: Array<AgentEvent>, interrupted: boolean) => {
    const t = turn;
    if (t !== undefined) {
      for (const [id, done] of t.tools) {
        if (!done) closeTool(id, interrupted ? "Cancelled" : "The turn ended first", true, out);
      }
      endStep(t, out);
      out.push(chunk(t, { type: "finish" }));
      turn = undefined;
    }
    if (usage !== undefined)
      out.push({
        type: "usage",
        tokens: usage,
        ...(contextTokens === undefined ? {} : { contextTokens }),
        ...(contextWindow === undefined ? {} : { contextWindow }),
      });
    usage = undefined;
    for (const id of asked) out.push({ type: "requestResolved", requestId: id });
    asked.clear();
  };

  const end = (out: Array<AgentEvent>, aborted: boolean) => {
    const error = turn?.error;
    flush(out, aborted);
    if (error !== undefined) out.push({ type: "turnEnd", reason: "error", error });
    else if (aborted) out.push({ type: "turnEnd", reason: "interrupted" });
    else out.push({ type: "turnEnd", reason: "completed" });
    out.push({ type: "status", status: "idle" });
  };

  const event = (e: SessionEvent): ReadonlyArray<AgentEvent> => {
    const out: Array<AgentEvent> = [];
    switch (e.type) {
      case "assistant.message_delta": {
        ensureTurn(out).streamedMessageIds.add(e.data.messageId);
        append("text", e.data.deltaContent, out);
        break;
      }
      case "assistant.reasoning_delta":
        append("reasoning", e.data.deltaContent, out);
        break;
      case "assistant.message": {
        const t = ensureTurn(out);
        if (!t.streamedMessageIds.has(e.data.messageId)) append("text", e.data.content, out);
        endStep(t, out);
        break;
      }
      case "tool.execution_start":
        openTool(e.data.toolCallId, copilotToolName(e.data), e.data.arguments, out);
        break;
      case "tool.execution_complete":
        closeTool(
          e.data.toolCallId,
          e.data.success ? (e.data.result?.content ?? "") : (e.data.error?.message ?? ""),
          !e.data.success,
          out,
        );
        break;
      case "assistant.usage":
        addUsage(e.data);
        break;
      case "session.usage_info":
        if (e.data.currentTokens > 0) contextTokens = e.data.currentTokens;
        if (e.data.tokenLimit > 0) contextWindow = e.data.tokenLimit;
        break;
      case "session.compaction_start":
        out.push({ type: "status", status: "compacting" });
        break;
      case "session.compaction_complete":
        if (turn !== undefined) out.push({ type: "status", status: "running" });
        break;
      case "session.error":
        if (turn === undefined) {
          out.push({ type: "notice", level: "error", message: e.data.message });
          break;
        }
        turn.error = e.data.message;
        end(out, false);
        break;
      case "session.idle":
        if (turn !== undefined) end(out, e.data.aborted === true);
        break;
      default:
        break;
    }
    return out;
  };

  return {
    event,
    started: () => {
      const out: Array<AgentEvent> = [];
      ensureTurn(out);
      return out;
    },
    approval: (request) => {
      const out: Array<AgentEvent> = [];
      if (
        request.kind === "approval" &&
        request.toolUseId !== undefined &&
        turn?.tools.has(request.toolUseId) !== true
      )
        openTool(request.toolUseId, request.toolName, unwrappedInput(request), out);
      asked.add(request.id);
      out.push({ type: "request", request });
      out.push({
        type: "status",
        status: request.kind === "approval" ? "awaitingApproval" : "awaitingInput",
      });
      return out;
    },
    resolved: (id) => {
      if (!asked.delete(id)) return [];
      return [
        { type: "requestResolved", requestId: id },
        ...(turn === undefined ? [] : [{ type: "status", status: "running" } as const]),
      ];
    },
    exited: () => {
      const out: Array<AgentEvent> = [];
      flush(out, false);
      return out;
    },
    running: () => turn !== undefined,
  };
};
