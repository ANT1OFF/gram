import type {
  AgentEvent,
  AgentFailure,
  AgentKind,
  ApprovalRequest,
  GramUIMessageChunk,
  MessageId,
  PlanItem,
  Question,
  QuestionRequest,
  RequestId,
  TokenUsage,
} from "@gram/contracts";

import { ACP_LIMITS, agentNotice, budget, dropLog, planItemsOf } from "./bounds.ts";
import { type AcpLog, type Json, record, text } from "./json.ts";
import { offeredOptions, scopeOf } from "./permissions.ts";

/** A call as Gram's cards draw it. */
export interface CardTool {
  readonly name: string;
  readonly input: Json;
}

/** What an agent's own updates can do to the turn under way. */
export interface TurnControls {
  /** Closes the step under way, as a finished model response does. */
  endStep(): void;
  /** The prompt the latest request sent, for the context meter. */
  setContextTokens(tokens: number): void;
  setContextWindow(window: number): void;
  /** The turn's usage, reported once it ends; `costUsd` adds to the session's price. */
  setTurnUsage(tokens: TokenUsage, costUsd?: number): void;
}

export interface AcpMapperOptions {
  readonly agent: AgentKind;
  /** A provider failure the runtime can back off from or hold until reset. */
  /** Buffer a bounded candidate provider warning until the prompt settles. */
  readonly terminalFailureText?: (value: string) => boolean;
  readonly possibleFailureText?: (value: string) => boolean;
  readonly promptFailure?: (error: string) => AgentFailure | undefined;
  /** The agent's name, which its notices are shown under (`agentNotice`). */
  readonly agentName: string;
  readonly newMessageId: () => MessageId;
  /** The session this thread runs; updates for any other are ignored. */
  readonly sessionId: string;
  /** A `tool_call`'s or permission request's call as the card draws it. */
  readonly toolOf: (update: Json) => CardTool;
  /** What a finished call said. */
  readonly outputOf: (update: Json) => string;
  /** The error a turn the agent declined ends with. */
  readonly refusal: string;
  /**
   * Whether a finished reply carries an id to fork at. ACP gives none, so it is Gram's own, which
   * says only which reply a fork was made at, never a place the agent can resume at.
   */
  readonly namesReplies?: boolean;
  /**
   * An update ACP doesn't define, or one the agent reads its own way, during a turn; `true` when it
   * took it, so the mapper doesn't log it as dropped.
   */
  readonly extension?: (update: Json, controls: TurnControls) => boolean;
  /** The usage the answer to `session/prompt` carries, when the agent reports it there. */
  readonly promptUsage?: (result: Json) => TokenUsage | undefined;
  /** Where an update the mapper drops is noted (`dropLog`). */
  readonly log?: AcpLog;
}

interface Turn {
  readonly messageId: MessageId;
  stepOpen: boolean;
  hasText: boolean;
  part: { readonly id: string; readonly kind: "text" | "reasoning" } | undefined;
  parts: number;
  readonly tools: Map<string, { name: string; done: boolean }>;
}

export interface AcpMapper {
  /** A `session/update`'s `update`. */
  update(update: Json): ReadonlyArray<AgentEvent>;
  /** A turn Gram started with `session/prompt`, or (`own`) one the agent began by itself. */
  started(own?: boolean): ReadonlyArray<AgentEvent>;
  /**
   * Records usage reported by a superseded `session/prompt` during mid-turn steering so it is
   * combined with the turn's final usage when the turn ends.
   */
  recordPromptUsage(result: Json): void;
  /**
   * `session/prompt` answered with `result`: the turn is over, for `stopReason`, or failed with
   * `error`.
   */
  ended(stopReason: string | undefined, error?: string, result?: Json): ReadonlyArray<AgentEvent>;
  /**
   * The agent's process ended mid-turn: its open calls fail, its message finishes, and its usage
   * and cards are settled, with no turn end, which the session's end stands for.
   */
  exited(): ReadonlyArray<AgentEvent>;
  /**
   * A `session/request_permission`, shown as an approval card under `requestId`; a helper agent's
   * (`helper`) stays up when the thread's turn ends.
   */
  permission(requestId: RequestId, params: Json, helper?: boolean): ReadonlyArray<AgentEvent>;
  /**
   * An `elicitation/create` form, shown as a question card under `requestId` that only a person
   * answers (`QuestionRequest.personOnly`), beside the call `toolCallId` when it is the turn's,
   * with a field-less form's `message` (`QuestionRequest.formMessage`).
   */
  question(
    requestId: RequestId,
    questions: ReadonlyArray<Question>,
    toolCallId: string | undefined,
    message?: string,
  ): ReadonlyArray<AgentEvent>;
  /** The card for `requestId` was answered, or its turn ended. */
  resolved(requestId: RequestId): ReadonlyArray<AgentEvent>;
  /** The session's prices summed so far, in US dollars. */
  readonly costUsd: () => number;
  /** The context window of the model the session runs on, for the usage meter. */
  setContextWindow(window: number | undefined): void;
  /** The model the session runs on, stamped onto each assistant reply for usage attribution. */
  setModel(model: string | undefined): void;
}

const TOOL_FLAGS = { providerExecuted: true, dynamic: true } as const;

const addUsage = (a: TokenUsage | undefined, b: TokenUsage): TokenUsage => {
  if (a === undefined) return b;
  const cacheRead = (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0);
  const cacheWrite = (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0);
  const reasoning = (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
  };
};

const CORE_KINDS: ReadonlySet<string> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
]);

/**
 * An ACP agent's updates as Gram's events: one assistant message per turn, its thinking and text
 * as parts, its calls as the cards know them, permission requests as approval cards, and the
 * turn's usage and price.
 */
export const makeAcpMapper = (options: AcpMapperOptions): AcpMapper => {
  let turn: Turn | undefined;
  let costUsd = 0;
  let priced = false;
  let pendingUsage: TokenUsage | undefined;
  let contextTokens: number | undefined;
  let contextWindow: number | undefined;
  let model: string | undefined;
  const asked = new Set<RequestId>();
  const helperAsked = new Set<RequestId>();
  let shownPlan: string | undefined;
  let unreadPlan: ReadonlyArray<PlanItem> | undefined;
  const planEvents = budget(ACP_LIMITS.planEvents);
  const notices = budget(ACP_LIMITS.notices);
  const drop = dropLog(options.log);

  const chunk = (t: Turn, c: GramUIMessageChunk): AgentEvent => ({
    type: "chunk",
    messageId: t.messageId,
    chunk: c,
  });

  const ensureTurn = (out: Array<AgentEvent>, own = false): Turn => {
    if (turn !== undefined) return turn;
    const t: Turn = {
      messageId: options.newMessageId(),
      stepOpen: false,
      hasText: false,
      part: undefined,
      parts: 0,
      tools: new Map(),
    };
    turn = t;
    out.push({ type: "status", status: "running" });
    out.push(
      chunk(t, {
        type: "start",
        messageId: t.messageId,
        messageMetadata: {
          agent: options.agent,
          agentSessionId: options.sessionId,
          ...(model === undefined ? {} : { model }),
          ...(own ? { initiator: "agent" as const } : {}),
        },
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
    if (kind === "text") t.hasText = true;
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

  const openTool = (update: Json, out: Array<AgentEvent>) => {
    const id = text(update["toolCallId"]);
    if (id === undefined) return;
    const t = ensureTurn(out);
    startStep(t, out);
    endPart(t, out);
    const tool = options.toolOf(update);
    if (!t.tools.has(id)) {
      t.tools.set(id, { name: tool.name, done: false });
      out.push(
        chunk(t, { type: "tool-input-start", toolCallId: id, toolName: tool.name, ...TOOL_FLAGS }),
      );
      out.push(
        chunk(t, {
          type: "tool-input-available",
          toolCallId: id,
          toolName: tool.name,
          input: tool.input,
          ...TOOL_FLAGS,
        }),
      );
    }
  };

  const finishTool = (update: Json, out: Array<AgentEvent>) => {
    const id = text(update["toolCallId"]);
    const status = text(update["status"]);
    const t = turn;
    if (id === undefined || t === undefined) return;
    if (!t.tools.has(id)) openTool(update, out);
    const tool = t.tools.get(id);
    if (tool === undefined || tool.done) return;
    if (status !== "completed" && status !== "failed") return;
    tool.done = true;
    t.hasText = false;
    const output = options.outputOf(update);
    out.push(
      chunk(
        t,
        status === "completed"
          ? { type: "tool-output-available", toolCallId: id, output, ...TOOL_FLAGS }
          : {
              type: "tool-output-error",
              toolCallId: id,
              errorText: output === "" ? "The tool failed" : output,
              ...TOOL_FLAGS,
            },
      ),
    );
  };

  const showPlan = (items: ReadonlyArray<PlanItem>, out: Array<AgentEvent>) => {
    const shown = JSON.stringify(items);
    if (shown === shownPlan) return;
    shownPlan = shown;
    out.push({ type: "plan", items });
  };

  const plan = (input: Json, out: Array<AgentEvent>) => {
    const entries = input["entries"];
    if (!Array.isArray(entries)) return drop("plan", "it has no entries");
    if (!planEvents.take()) {
      unreadPlan = planItemsOf(entries);
      return drop(
        "plan",
        "the turn has shown as many plans as Gram shows; the latest shows at its end",
      );
    }
    unreadPlan = undefined;
    showPlan(planItemsOf(entries), out);
  };

  const showUnreadPlan = (out: Array<AgentEvent>) => {
    const items = unreadPlan;
    unreadPlan = undefined;
    if (items !== undefined) showPlan(items, out);
  };

  const notice = (input: Json, out: Array<AgentEvent>) => {
    const title = text(input["title"]);
    if (title === undefined || title.trim() === "") return drop("notice", "it has no title");
    if (!notices.take()) return drop("notice", "the turn has shown as many notices as Gram shows");
    const shown = agentNotice(
      options.agentName,
      title,
      text(input["description"]),
      text(input["severity"]) ?? "",
    );
    out.push({ type: "notice", ...shown });
  };

  let candidate = "";
  const drainCandidate = (out: Array<AgentEvent>) => {
    if (candidate !== "") append("text", candidate, out);
    candidate = "";
  };

  const update = (input: Json): ReadonlyArray<AgentEvent> => {
    const out: Array<AgentEvent> = [];
    const kind = text(input["sessionUpdate"]) ?? "";
    if (kind !== "agent_message_chunk" && kind !== "usage_update") drainCandidate(out);
    switch (kind) {
      case "plan":
        plan(input, out);
        return out;
      case "notice":
        notice(input, out);
        return out;
    }
    const t = turn;
    if (t === undefined) {
      if (!CORE_KINDS.has(kind)) drop(kind, "it came outside a turn");
      return out;
    }
    switch (kind) {
      case "agent_message_chunk": {
        const value = candidate + (text(record(input["content"])["text"]) ?? "");
        if (!t.hasText && value.length <= 1024 && options.possibleFailureText?.(value))
          candidate = value;
        else {
          candidate = "";
          append("text", value, out);
        }
        break;
      }
      case "agent_thought_chunk":
        append("reasoning", text(record(input["content"])["text"]) ?? "", out);
        break;
      case "tool_call":
        openTool(input, out);
        break;
      case "tool_call_update":
        finishTool(input, out);
        break;
      default: {
        const handled = options.extension?.(input, {
          endStep: () => endStep(t, out),
          setContextTokens: (tokens) => {
            if (tokens > 0) contextTokens = tokens;
          },
          setContextWindow: (window) => {
            if (window > 0) contextWindow = window;
          },
          setTurnUsage: (tokens, price) => {
            if (price !== undefined) {
              costUsd += price;
              priced = true;
            }
            pendingUsage = tokens;
          },
        });
        if (handled !== true) drop(kind, "Gram doesn't show it");
        break;
      }
    }
    return out;
  };

  const flush = (out: Array<AgentEvent>, interrupted: boolean, result?: Json) => {
    showUnreadPlan(out);
    const t = turn;
    if (t !== undefined) {
      for (const [id, tool] of t.tools) {
        if (tool.done) continue;
        tool.done = true;
        out.push(
          chunk(t, {
            type: "tool-output-error",
            toolCallId: id,
            errorText: interrupted ? "Cancelled" : "The turn ended before the tool finished",
            ...TOOL_FLAGS,
          }),
        );
      }
      endStep(t, out);
      if (options.namesReplies === true)
        out.push(
          chunk(t, {
            type: "message-metadata",
            messageMetadata: { agentMessageIds: [t.messageId] },
          }),
        );
      out.push(chunk(t, { type: "finish" }));
      turn = undefined;
    }
    const reported = result === undefined ? undefined : options.promptUsage?.(result);
    if (reported !== undefined) pendingUsage = addUsage(pendingUsage, reported);
    if (pendingUsage !== undefined) {
      out.push({
        type: "usage",
        tokens: pendingUsage,
        ...(priced ? { costUsd } : {}),
        ...(contextTokens === undefined ? {} : { contextTokens }),
        ...(contextWindow === undefined ? {} : { contextWindow }),
      });
    }
    pendingUsage = undefined;
    for (const id of asked) out.push({ type: "requestResolved", requestId: id });
    asked.clear();
  };

  const ended = (
    stopReason: string | undefined,
    error?: string,
    result?: Json,
  ): ReadonlyArray<AgentEvent> => {
    const out: Array<AgentEvent> = [];
    const interrupted = stopReason === "cancelled";
    const refusal =
      stopReason === "refusal"
        ? (text(result?.["message"]) ?? text(result?.["reason"]))
        : undefined;
    if (!interrupted && candidate && options.terminalFailureText?.(candidate)) {
      if (error === undefined || options.promptFailure?.(error)?.retryable !== false)
        error = candidate.trim();
      candidate = "";
    } else {
      drainCandidate(out);
      if (refusal && options.promptFailure?.(refusal)) error = refusal;
    }
    flush(out, interrupted, result);
    if (error !== undefined) {
      const failure = options.promptFailure?.(error);
      out.push({
        type: "turnEnd",
        reason: "error",
        error,
        ...(failure === undefined ? {} : { failure }),
      });
    } else if (interrupted) out.push({ type: "turnEnd", reason: "interrupted" });
    else if (stopReason === "max_turn_requests") out.push({ type: "turnEnd", reason: "maxTurns" });
    else if (stopReason === "refusal")
      out.push({ type: "turnEnd", reason: "error", error: options.refusal });
    else out.push({ type: "turnEnd", reason: "completed" });
    out.push({ type: "status", status: helperAsked.size > 0 ? "awaitingApproval" : "idle" });
    return out;
  };

  const permission = (
    requestId: RequestId,
    params: Json,
    helper = false,
  ): ReadonlyArray<AgentEvent> => {
    const out: Array<AgentEvent> = [];
    if (!helper) drainCandidate(out);
    const call = record(params["toolCall"]);
    const scopes = [
      ...new Set(
        offeredOptions(params)
          .map(scopeOf)
          .filter((scope) => scope !== undefined),
      ),
    ];
    const toolUseId = text(call["toolCallId"]);
    if (!helper && toolUseId !== undefined && turn?.tools.has(toolUseId) !== true)
      openTool(call, out);
    const tool = options.toolOf(call);
    const title = text(call["title"]);
    const request: ApprovalRequest = {
      kind: "approval",
      id: requestId,
      ...(toolUseId === undefined ? {} : { toolUseId }),
      toolName: tool.name,
      displayName: tool.name,
      input: tool.input,
      ...(title === undefined ? {} : { description: title }),
      suggestions: [],
      ...(scopes.length > 0 ? { scopes } : { scopes: ["once"] }),
      ...(helper ? { helper: true } : {}),
    };
    (helper ? helperAsked : asked).add(requestId);
    out.push({ type: "request", request });
    out.push({ type: "status", status: "awaitingApproval" });
    return out;
  };

  const question = (
    requestId: RequestId,
    questions: ReadonlyArray<Question>,
    toolCallId: string | undefined,
    message?: string,
  ): ReadonlyArray<AgentEvent> => {
    const out: Array<AgentEvent> = [];
    drainCandidate(out);
    const request: QuestionRequest = {
      kind: "question",
      id: requestId,
      personOnly: true,
      ...(message === undefined ? {} : { formMessage: message }),
      ...(toolCallId !== undefined && turn?.tools.has(toolCallId) === true
        ? { toolUseId: toolCallId }
        : {}),
      questions,
    };
    asked.add(requestId);
    return [...out, { type: "request", request }, { type: "status", status: "awaitingInput" }];
  };

  return {
    update,
    started: (own = false) => {
      const out: Array<AgentEvent> = [];
      showUnreadPlan(out);
      planEvents.reset();
      notices.reset();
      ensureTurn(out, own);
      return out;
    },
    recordPromptUsage: (result) => {
      const reported = options.promptUsage?.(result);
      if (reported !== undefined) pendingUsage = addUsage(pendingUsage, reported);
    },
    ended,
    exited: () => {
      const out: Array<AgentEvent> = [];
      drainCandidate(out);
      flush(out, false);
      return out;
    },
    permission,
    question,
    resolved: (requestId) => {
      const helper = helperAsked.delete(requestId);
      if (!helper && !asked.delete(requestId)) return [];
      const out: Array<AgentEvent> = [{ type: "requestResolved", requestId }];
      if (turn !== undefined) out.push({ type: "status", status: "running" });
      else if (helper && helperAsked.size === 0) out.push({ type: "status", status: "idle" });
      return out;
    },
    costUsd: () => costUsd,
    setContextWindow: (window) => {
      contextWindow = window;
    },
    setModel: (next) => {
      model = next === undefined || next === "" ? undefined : next;
    },
  };
};
