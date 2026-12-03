import type {
  AgentEvent,
  AgentKind,
  ApprovalRequest,
  CompactionActivity,
  GramUIMessageChunk,
  MessageId,
  PlanItem,
  PlanItemStatus,
  Question,
  QuestionRequest,
  RequestId,
  TokenUsage,
} from "@gram/contracts";

import { type AcpLog, type Json, record, records, text } from "./json.ts";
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
   * An update ACP doesn't define, or one the agent reads its own way, during a turn; `true` when it
   * took it, so the mapper doesn't log it as dropped.
   */
  readonly extension?: (update: Json, controls: TurnControls) => boolean;
  /** The usage the answer to `session/prompt` carries, when the agent reports it there. */
  readonly promptUsage?: (result: Json) => TokenUsage | undefined;
  /** Where an update the mapper drops is noted, once per kind and reason. */
  readonly log?: AcpLog;
  /** Epoch ms now; a compaction's start. */
  readonly now?: () => number;
}

interface Turn {
  readonly messageId: MessageId;
  stepOpen: boolean;
  part: { readonly id: string; readonly kind: "text" | "reasoning" } | undefined;
  parts: number;
  readonly tools: Map<string, { name: string; done: boolean }>;
}

export interface AcpMapper {
  /** A `session/update`'s `update`. */
  update(update: Json): ReadonlyArray<AgentEvent>;
  /** A turn Gram started with `session/prompt` of `prompt`; `/compact` makes its compaction manual. */
  started(prompt?: string): ReadonlyArray<AgentEvent>;
  /**
   * `session/prompt` answered with `result`: the turn is over, for `stopReason`, or failed with
   * `error`.
   */
  ended(stopReason: string | undefined, error?: string, result?: Json): ReadonlyArray<AgentEvent>;
  /**
   * A `session/request_permission`, shown as an approval card under `requestId`. `child` names the
   * subagent that asks, for a request from one of the session's child sessions, whose calls the
   * thread doesn't draw.
   */
  permission(requestId: RequestId, params: Json, child?: string): ReadonlyArray<AgentEvent>;
  /**
   * An `elicitation/create` form, shown as a question card under `requestId`, beside the call
   * `toolCallId` when it is one of the turn's.
   */
  question(
    requestId: RequestId,
    questions: ReadonlyArray<Question>,
    toolCallId?: string,
  ): ReadonlyArray<AgentEvent>;
  /** The card for `requestId` was answered, or its turn ended. */
  resolved(requestId: RequestId): ReadonlyArray<AgentEvent>;
  /** The session's prices summed so far, in US dollars. */
  readonly costUsd: () => number;
  /** The context window of the model the session runs on, for the usage meter. */
  setContextWindow(window: number | undefined): void;
}

const TOOL_FLAGS = { providerExecuted: true, dynamic: true } as const;

const CORE_KINDS: ReadonlySet<string> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
]);

const PLAN_STATUS: ReadonlyMap<string, PlanItemStatus> = new Map([
  ["pending", "pending"],
  ["in_progress", "inProgress"],
  ["completed", "completed"],
]);

/**
 * What an agent's updates may hold the thread to: its plans, their items and text, its notices and
 * the compactions it reports at once. Past these an update is cut down or dropped, with a log line.
 */
export const ACP_LIMITS = {
  plans: 16,
  planItems: 100,
  text: 500,
  noticesPerTurn: 10,
  notice: 1_000,
  compactions: 8,
  compactionSummary: 20_000,
  loggedDrops: 64,
  kindInLog: 64,
} as const;

const clip = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);

const planItemsOf = (entries: ReadonlyArray<Json>): ReadonlyArray<PlanItem> =>
  entries.slice(0, ACP_LIMITS.planItems).flatMap((entry): Array<PlanItem> => {
    const content = text(entry["content"])?.trim();
    const status = PLAN_STATUS.get(text(entry["status"]) ?? "");
    return content === undefined || content === "" || status === undefined
      ? []
      : [{ content: clip(content, ACP_LIMITS.text), status }];
  });

const CHECKLIST_LINE = /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/;

const checklistOf = (markdown: string): ReadonlyArray<PlanItem> =>
  markdown
    .split("\n", ACP_LIMITS.planItems * 20)
    .flatMap((line): Array<PlanItem> => {
      const match = CHECKLIST_LINE.exec(line);
      if (match === null) return [];
      return [
        {
          content: clip(match[2]!, ACP_LIMITS.text),
          status: match[1] === " " ? "pending" : "completed",
        },
      ];
    })
    .slice(0, ACP_LIMITS.planItems);

const NOTICE_LEVELS: ReadonlyMap<string, "info" | "warning" | "error"> = new Map([
  ["info", "info"],
  ["warning", "warning"],
  ["error", "error"],
]);

const COMPACTION_ENDS: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"]);

const MANUAL_COMPACT = /^\s*\/compact\b/;

const wholeCount = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

const textOfBlocks = (blocks: unknown): string =>
  records(blocks)
    .flatMap((block) => (block["type"] === "text" ? (text(block["text"]) ?? []) : []))
    .join("");

interface Compaction {
  summary: string;
  shown: boolean;
}

/**
 * An ACP agent's updates as Gram's events: one assistant message per turn, its thinking and text
 * as parts, its calls as the cards know them, permission requests as approval cards, and the
 * turn's usage and price.
 */
export const makeAcpMapper = (options: AcpMapperOptions): AcpMapper => {
  let turn: Turn | undefined;
  let costUsd = 0;
  let sessionCost: number | undefined;
  let reportedCost: number | undefined;
  let priced = false;
  let pendingUsage: TokenUsage | undefined;
  let contextTokens: number | undefined;
  let contextWindow: number | undefined;
  const asked = new Set<RequestId>();
  const plans = new Map<string, ReadonlyArray<PlanItem>>();
  let shownPlan = "[]";
  const compactions = new Map<string, Compaction>();
  const finished = new Set<string>();
  let manualTurn = false;
  let notices = 0;
  const now = options.now ?? Date.now;
  const logged = new Set<string>();

  const drop = (kind: string, why: string) => {
    const named = clip(kind, ACP_LIMITS.kindInLog);
    const key = `${named}\u0000${why}`;
    if (logged.has(key) || logged.size >= ACP_LIMITS.loggedDrops) return;
    logged.add(key);
    options.log?.(`dropped a ${named} update: ${why}`);
  };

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
    };
    turn = t;
    out.push({ type: "status", status: "running" });
    out.push(
      chunk(t, {
        type: "start",
        messageId: t.messageId,
        messageMetadata: { agent: options.agent, agentSessionId: options.sessionId },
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

  const showPlan = (out: Array<AgentEvent>) => {
    const items = [...plans.values()].flat().slice(0, ACP_LIMITS.planItems);
    const shown = JSON.stringify(items);
    if (shown === shownPlan) return;
    shownPlan = shown;
    out.push({ type: "plan", items });
  };

  const keepPlan = (kind: string, id: string, items: ReadonlyArray<PlanItem>) => {
    if (!plans.has(id) && plans.size >= ACP_LIMITS.plans)
      return drop(kind, "the session keeps as many plans as Gram shows");
    plans.set(id, items);
  };

  const plan = (kind: string, input: Json, out: Array<AgentEvent>) => {
    if (kind === "plan") {
      if (!Array.isArray(input["entries"])) return drop(kind, "it has no entries");
      keepPlan(kind, "", planItemsOf(records(input["entries"])));
      return showPlan(out);
    }
    const body = kind === "plan_update" ? record(input["plan"]) : input;
    const id = text(body["planId"]);
    if (id === undefined || id === "" || id.length > ACP_LIMITS.text)
      return drop(kind, "it names no plan");
    if (kind === "plan_removed") {
      if (plans.delete(id)) showPlan(out);
      return;
    }
    const type = text(body["type"]);
    if (type === "items") {
      if (!Array.isArray(body["entries"])) return drop(kind, "its plan has no entries");
      keepPlan(kind, id, planItemsOf(records(body["entries"])));
    } else if (type === "markdown") {
      const markdown = text(body["content"]);
      if (markdown === undefined) return drop(kind, "its Markdown plan has no content");
      const items = checklistOf(markdown);
      if (items.length === 0) drop(kind, "a Markdown plan without a checklist isn't shown");
      keepPlan(kind, id, items);
    } else return drop(kind, "its plan is of a type Gram doesn't know");
    showPlan(out);
  };

  const notice = (input: Json, out: Array<AgentEvent>) => {
    const title = text(input["title"])?.trim();
    if (title === undefined || title === "") return drop("notice", "it has no title");
    if (notices >= ACP_LIMITS.noticesPerTurn)
      return drop("notice", "the turn has shown as many notices as Gram shows");
    notices += 1;
    const level = NOTICE_LEVELS.get(text(input["severity"]) ?? "") ?? "info";
    const detail = text(input["description"])?.trim();
    const message = detail === undefined || detail === "" ? title : `${title}: ${detail}`;
    out.push({ type: "notice", level, message: clip(message, ACP_LIMITS.notice) });
  };

  const compactionOf = (kind: string, id: string | undefined): Compaction | undefined => {
    if (id === undefined || id === "" || id.length > ACP_LIMITS.text) {
      drop(kind, "it names no compaction");
      return undefined;
    }
    if (finished.has(id)) return undefined;
    const known = compactions.get(id);
    if (known !== undefined) return known;
    if (compactions.size >= ACP_LIMITS.compactions) {
      drop(kind, "more compactions run at once than Gram follows");
      return undefined;
    }
    const fresh: Compaction = { summary: "", shown: false };
    compactions.set(id, fresh);
    return fresh;
  };

  const compacting = () => [...compactions.values()].some((each) => each.shown);

  const compaction = (kind: string, input: Json, out: Array<AgentEvent>) => {
    const id = text(input["compactionId"]);
    const entity = compactionOf(kind, id);
    if (entity === undefined || id === undefined) return;
    if (kind === "compaction_summary_chunk") {
      const block = record(input["content"]);
      if (block["type"] !== "text") return drop(kind, "its content isn't text");
      entity.summary = clip(
        entity.summary + (text(block["text"]) ?? ""),
        ACP_LIMITS.compactionSummary,
      );
      return;
    }
    if ("summary" in input)
      entity.summary = clip(textOfBlocks(input["summary"]), ACP_LIMITS.compactionSummary);
    const status = text(input["status"]);
    if (status === undefined) return drop(kind, "it has no status");
    if (status === "in_progress") {
      if (entity.shown) return;
      const already = compacting();
      entity.shown = true;
      if (already) return;
      const activity: CompactionActivity = {
        startedAt: now(),
        ...(contextTokens === undefined ? {} : { preTokens: contextTokens }),
      };
      out.push({ type: "status", status: "compacting", compaction: activity });
      return;
    }
    if (!COMPACTION_ENDS.has(status)) return drop(kind, "its status is unknown");
    const wasShown = entity.shown;
    compactions.delete(id);
    if (finished.size >= ACP_LIMITS.compactions * 4) finished.clear();
    finished.add(id);
    if (status === "failed") {
      const error = text(input["error"])?.trim();
      out.push({
        type: "notice",
        level: "warning",
        message: clip(
          error === undefined || error === "" ? "Compaction failed" : `Compaction failed: ${error}`,
          ACP_LIMITS.notice,
        ),
      });
    }
    const t = turn;
    if (status === "completed" && t !== undefined) {
      endPart(t, out);
      const summary = entity.summary.trim();
      out.push(
        chunk(t, {
          type: "data-compaction",
          id: `compaction:${id}`,
          data: {
            trigger: manualTurn ? "manual" : "auto",
            ...(contextTokens === undefined ? {} : { preTokens: contextTokens }),
            at: now(),
            ...(summary === "" ? {} : { summary }),
          },
        }),
      );
    }
    if (wasShown && !compacting())
      out.push({ type: "status", status: turn === undefined ? "idle" : "running" });
  };

  const usage = (input: Json) => {
    const used = wholeCount(input["used"]);
    const size = wholeCount(input["size"]);
    if (used === undefined || size === undefined)
      drop("usage_update", "it has no whole context reading");
    if (used !== undefined && used > 0) contextTokens = used;
    if (size !== undefined && size > 0) contextWindow = size;
    if (input["cost"] === undefined || input["cost"] === null) return;
    const cost = record(input["cost"]);
    const amount = cost["amount"];
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 1e9)
      return drop("usage_update", "its cost has no amount Gram can read");
    if (text(cost["currency"])?.toUpperCase() !== "USD")
      return drop("usage_update", "its cost isn't in US dollars");
    sessionCost = amount;
    priced = true;
  };

  const update = (input: Json): ReadonlyArray<AgentEvent> => {
    const out: Array<AgentEvent> = [];
    const kind = text(input["sessionUpdate"]) ?? "";
    switch (kind) {
      case "plan":
      case "plan_update":
      case "plan_removed":
        plan(kind, input, out);
        return out;
      case "notice":
        notice(input, out);
        return out;
      case "compaction_update":
      case "compaction_summary_chunk":
        compaction(kind, input, out);
        return out;
      case "usage_update":
        usage(input);
        return out;
    }
    const t = turn;
    if (t === undefined) {
      if (!CORE_KINDS.has(kind)) drop(kind === "" ? "untyped" : kind, "it came outside a turn");
      return out;
    }
    switch (kind) {
      case "agent_message_chunk":
        append("text", text(record(input["content"])["text"]) ?? "", out);
        break;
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
        if (handled !== true) drop(kind === "" ? "untyped" : kind, "Gram doesn't show it");
        break;
      }
    }
    return out;
  };

  const ended = (
    stopReason: string | undefined,
    error?: string,
    result?: Json,
  ): ReadonlyArray<AgentEvent> => {
    const out: Array<AgentEvent> = [];
    const t = turn;
    const interrupted = stopReason === "cancelled";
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
      out.push(chunk(t, { type: "finish" }));
      turn = undefined;
    }
    if (compactions.size > 0) compactions.clear();
    const reported = result === undefined ? undefined : options.promptUsage?.(result);
    if (reported !== undefined) pendingUsage = reported;
    if (pendingUsage === undefined && sessionCost !== undefined && sessionCost !== reportedCost)
      pendingUsage = { inputTokens: 0, outputTokens: 0 };
    if (pendingUsage !== undefined) {
      reportedCost = sessionCost;
      out.push({
        type: "usage",
        tokens: pendingUsage,
        ...(priced ? { costUsd: sessionCost ?? costUsd } : {}),
        ...(contextTokens === undefined ? {} : { contextTokens }),
        ...(contextWindow === undefined ? {} : { contextWindow }),
      });
    }
    pendingUsage = undefined;
    for (const id of asked) out.push({ type: "requestResolved", requestId: id });
    asked.clear();
    if (error !== undefined) out.push({ type: "turnEnd", reason: "error", error });
    else if (interrupted) out.push({ type: "turnEnd", reason: "interrupted" });
    else if (stopReason === "max_turn_requests") out.push({ type: "turnEnd", reason: "maxTurns" });
    else if (stopReason === "refusal")
      out.push({ type: "turnEnd", reason: "error", error: options.refusal });
    else out.push({ type: "turnEnd", reason: "completed" });
    out.push({ type: "status", status: "idle" });
    return out;
  };

  const permission = (
    requestId: RequestId,
    params: Json,
    child?: string,
  ): ReadonlyArray<AgentEvent> => {
    const out: Array<AgentEvent> = [];
    const call = record(params["toolCall"]);
    const scopes = [
      ...new Set(
        offeredOptions(params)
          .map(scopeOf)
          .filter((scope) => scope !== undefined),
      ),
    ];
    const toolUseId = child === undefined ? text(call["toolCallId"]) : undefined;
    if (toolUseId !== undefined && turn?.tools.has(toolUseId) !== true) openTool(call, out);
    const tool = options.toolOf(call);
    const called = text(call["title"]);
    const title = child === undefined ? called : `${child}: ${called ?? tool.name}`;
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
    };
    asked.add(requestId);
    out.push({ type: "request", request });
    out.push({ type: "status", status: "awaitingApproval" });
    return out;
  };

  const question = (
    requestId: RequestId,
    questions: ReadonlyArray<Question>,
    toolCallId?: string,
  ): ReadonlyArray<AgentEvent> => {
    const request: QuestionRequest = {
      kind: "question",
      id: requestId,
      personOnly: true,
      ...(toolCallId !== undefined && turn?.tools.has(toolCallId) === true
        ? { toolUseId: toolCallId }
        : {}),
      questions,
    };
    asked.add(requestId);
    return [
      { type: "request", request },
      { type: "status", status: "awaitingInput" },
    ];
  };

  return {
    update,
    question,
    started: (prompt) => {
      manualTurn = prompt !== undefined && MANUAL_COMPACT.test(prompt);
      notices = 0;
      const out: Array<AgentEvent> = [];
      ensureTurn(out);
      return out;
    },
    ended,
    permission,
    resolved: (requestId) => {
      if (!asked.delete(requestId)) return [];
      return [
        { type: "requestResolved", requestId },
        ...(turn === undefined ? [] : [{ type: "status", status: "running" } as const]),
      ];
    },
    costUsd: () => sessionCost ?? costUsd,
    setContextWindow: (window) => {
      contextWindow = window;
    },
  };
};
