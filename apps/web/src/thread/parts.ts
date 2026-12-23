import {
  fileEditsOf,
  type ClaudeTools,
  type FileEdit,
  type SubagentUsageData,
  type GramUIMessage,
} from "@gram/contracts";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import {
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleX,
  RotateCcw,
  ShieldQuestion,
  type LucideIcon,
} from "lucide-react";

import { Spinner } from "@/motion/spinner";

export type MessagePart = GramUIMessage["parts"][number];
export type AnyToolPart = ToolUIPart<ClaudeTools> | DynamicToolUIPart;
export type ToolPartOf<Name extends keyof ClaudeTools> = Extract<
  AnyToolPart,
  { type: `tool-${Name}` }
>;

export function isToolPart(part: MessagePart): part is AnyToolPart {
  return part.type === "dynamic-tool" || part.type.startsWith("tool-");
}

export const toolNameOf = (part: AnyToolPart) =>
  part.type === "dynamic-tool" ? part.toolName : part.type.slice("tool-".length);

const PATH_FIELDS: ReadonlySet<string> = new Set([
  "file_path",
  "filePath",
  "notebook_path",
  "path",
]);

const CLOSED_STRING = /(?:^|[^\\])(?:\\\\)*"\s*$/;

/**
 * A tool call as its card reads it: while its input streams in, less a path that hasn't all
 * arrived. Half a path names another file or folder, which a card would show and take back with
 * every delta.
 */
export function readablePart<P extends AnyToolPart>(part: P): P {
  if (part.state !== "input-streaming") return part;
  const { input, rawInput } = part as { input?: unknown; rawInput?: unknown };
  if (typeof input !== "object" || input === null || typeof rawInput !== "string") return part;
  const last = Object.keys(input).at(-1);
  if (last === undefined || !PATH_FIELDS.has(last) || CLOSED_STRING.test(rawInput)) return part;
  return { ...part, input: { ...input, [last]: undefined } };
}

/** The files a tool call changed, read into the shared shape; `[]` for a call that changes none. */
export const partEdits = (part: AnyToolPart): FileEdit[] =>
  fileEditsOf(
    toolNameOf(part),
    readablePart(part).input,
    part.state === "output-available" ? part.output : undefined,
  );

export type ToolPhase =
  | "pending"
  | "running"
  | "awaiting"
  | "done"
  | "error"
  /** It failed, and the same request worked when the agent made it again. */
  | "retried"
  | "denied"
  | "cancelled";

const CUT_OFF_TEXT = "The user doesn't want to take this action right now";

/** The call was cut off by an interrupt, which Claude Code words as if the user declined it. */
export const cutOffByInterrupt = (errorText: string | undefined): boolean =>
  errorText?.includes(CUT_OFF_TEXT) === true;

/** What an interrupted call says in place of Claude Code's words, which blame the user. */
export const CUT_OFF_REASON =
  "The turn was interrupted before this call finished. Nobody declined it, and the agent can run it again.";

/** What a call that failed and then worked says above its error. */
export const RETRIED_REASON =
  "This try failed. The agent made the same request again and it worked.";

export function toolPhase(
  state: AnyToolPart["state"],
  errorText?: string,
  preliminary = false,
): ToolPhase {
  switch (state) {
    case "input-streaming":
      return "pending";
    case "input-available":
    case "approval-responded":
      return "running";
    case "approval-requested":
      return "awaiting";
    case "output-available":
      return preliminary ? "running" : "done";
    case "output-error":
      return errorText === "Cancelled" || cutOffByInterrupt(errorText) ? "cancelled" : "error";
    case "output-denied":
      return "denied";
  }
}

/** Icon shape + text per phase, so tool state never relies on colour alone. */
export const PHASE_DISPLAY: Record<ToolPhase, { label: string; icon: LucideIcon; tone: string }> = {
  pending: { label: "Preparing", icon: CircleDashed, tone: "text-muted-foreground" },
  running: { label: "Running", icon: Spinner, tone: "text-status-working" },
  awaiting: { label: "Waiting for your approval", icon: ShieldQuestion, tone: "text-status-needs" },
  done: { label: "Done", icon: CircleCheck, tone: "text-success" },
  error: { label: "Error", icon: CircleX, tone: "text-destructive" },
  retried: { label: "Retried", icon: RotateCcw, tone: "text-muted-foreground" },
  cancelled: { label: "Cancelled", icon: CircleSlash, tone: "text-muted-foreground" },
  denied: { label: "Denied", icon: CircleSlash, tone: "text-muted-foreground" },
};

export interface SplitMessages {
  /** Messages rendered in the transcript. */
  top: readonly GramUIMessage[];
  /** Subagent transcripts keyed by the Task tool call that spawned them. */
  children: ReadonlyMap<string, readonly GramUIMessage[]>;
  /**
   * The newest snapshot for each subagent run, keyed by its tool call id. The server puts the part
   * on the run's own transcript once that lane has opened and on the reply before then, so the
   * whole history is swept rather than one message.
   */
  subagentUsage: ReadonlyMap<string, SubagentUsageData>;
}

/**
 * When `next` differs from `previous` at exactly one index and keeps the same message id there (as
 * a streamed chunk updating one message in place does), returns that index and the old/new pair.
 */
export function singleMessageChange(
  previous: readonly GramUIMessage[],
  next: readonly GramUIMessage[],
):
  | { readonly index: number; readonly before: GramUIMessage; readonly after: GramUIMessage }
  | undefined {
  const n = next.length;
  if (n === 0 || previous.length !== n) return undefined;
  let index = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (previous[i] !== next[i]) {
      if (index !== -1) return undefined;
      index = i;
    }
  }
  if (index === -1) return undefined;
  const before = previous[index]!;
  const after = next[index]!;
  return before.id === after.id ? { index, before, after } : undefined;
}

const hasSubagentUsage = (message: GramUIMessage): boolean =>
  message.parts.some((part) => part.type === "data-subagent-usage");

/**
 * Updates a prior `splitSubagents` result without rescanning unchanged history when a single
 * top-level message changed in place without carrying subagent usage.
 */
export function incrementalSplitSubagents(
  previous:
    | { readonly messages: readonly GramUIMessage[]; readonly split: SplitMessages }
    | undefined,
  messages: readonly GramUIMessage[],
): SplitMessages {
  if (previous !== undefined) {
    if (previous.messages === messages) return previous.split;
    const change = singleMessageChange(previous.messages, messages);
    if (
      change !== undefined &&
      change.before.metadata?.parentToolUseId === undefined &&
      change.after.metadata?.parentToolUseId === undefined &&
      !hasSubagentUsage(change.before) &&
      !hasSubagentUsage(change.after)
    ) {
      if (previous.split.children.size === 0) {
        return {
          top: messages,
          children: previous.split.children,
          subagentUsage: previous.split.subagentUsage,
        };
      }
      const topIndex = previous.split.top.findLastIndex((m) => m.id === change.after.id);
      if (topIndex !== -1) {
        return {
          top: previous.split.top.with(topIndex, change.after),
          children: previous.split.children,
          subagentUsage: previous.split.subagentUsage,
        };
      }
    }
  }
  return splitSubagents(messages);
}

export function splitSubagents(messages: readonly GramUIMessage[]): SplitMessages {
  const top: GramUIMessage[] = [];
  const children = new Map<string, GramUIMessage[]>();
  const subagentUsage = new Map<string, SubagentUsageData>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "data-subagent-usage") subagentUsage.set(part.data.toolCallId, part.data);
    }
    const parent = message.metadata?.parentToolUseId;
    if (parent === undefined) {
      top.push(message);
      continue;
    }
    const list = children.get(parent);
    if (list) list.push(message);
    else children.set(parent, [message]);
  }
  return { top, children, subagentUsage };
}

/** Whether two subagent maps hold the same transcripts, message for message. */
export const sameSubagents = (
  a: ReadonlyMap<string, readonly GramUIMessage[]>,
  b: ReadonlyMap<string, readonly GramUIMessage[]>,
): boolean =>
  a.size === b.size &&
  [...a].every(([toolCallId, list]) => {
    const other = b.get(toolCallId);
    return (
      other !== undefined &&
      other.length === list.length &&
      list.every((message, i) => other[i] === message)
    );
  });

/** Whether two usage maps hold the same snapshots. */
export const sameSubagentUsage = (
  a: ReadonlyMap<string, SubagentUsageData>,
  b: ReadonlyMap<string, SubagentUsageData>,
): boolean =>
  a.size === b.size && [...a].every(([toolCallId, usage]) => b.get(toolCallId) === usage);

export interface Chapter {
  id: string;
  /** Stable top-level anchor; resolve its current index when activated. */
  messageId: string;
  title: string;
  kind: "prompt" | "chapter";
  /** Index into `SplitMessages.top`. */
  index: number;
}

/** Whether two chapter lists would draw the same rail. */
export const sameChapters = (a: readonly Chapter[], b: readonly Chapter[]): boolean =>
  a.length === b.length &&
  a.every((chapter, i) => {
    const other = b[i]!;
    return (
      chapter.id === other.id &&
      chapter.messageId === other.messageId &&
      chapter.title === other.title &&
      chapter.kind === other.kind &&
      chapter.index === other.index
    );
  });

export function chaptersOf(top: readonly GramUIMessage[]): Chapter[] {
  return top.flatMap((message, index): Chapter[] => {
    if (message.metadata?.parentToolUseId !== undefined) return [];
    const explicit = message.parts.flatMap((part): Chapter[] =>
      part.type === "data-chapter"
        ? [
            {
              id: JSON.stringify([message.id, part.data.id]),
              messageId: message.id,
              title: part.data.title,
              kind: "chapter",
              index,
            },
          ]
        : [],
    );
    if (explicit.length > 0 || message.role !== "user") return explicit;
    if (
      message.parts.some(
        (part) =>
          part.type === "data-review-notice" ||
          part.type === "data-human-review-notice" ||
          part.type === "data-orchestration-digest",
      )
    )
      return [];
    const text = message.parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join(" ")
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim();
    const preview = Array.from(text.slice(0, 162)).slice(0, 80).join("");
    const title = preview
      ? preview + (preview.length < text.length ? "…" : "")
      : message.parts.some((part) => part.type === "file")
        ? "Attachment prompt"
        : message.parts.some((part) => part.type !== "text")
          ? "Non-text prompt"
          : "Empty prompt";
    return [
      { id: JSON.stringify([message.id]), messageId: message.id, title, kind: "prompt", index },
    ];
  });
}

/**
 * Returns `previous.value` without running `compute` when `messages` differs from
 * `previous.messages` at most at one in-place message that `unchanged` says cannot affect the
 * derived result.
 */
export function keepOnSingleChange<T>(
  previous: { readonly messages: readonly GramUIMessage[]; readonly value: T } | undefined,
  messages: readonly GramUIMessage[],
  unchanged: (before: GramUIMessage, after: GramUIMessage) => boolean,
  compute: (messages: readonly GramUIMessage[]) => T,
): T {
  if (previous !== undefined) {
    if (previous.messages === messages) return previous.value;
    const change = singleMessageChange(previous.messages, messages);
    if (change !== undefined && unchanged(change.before, change.after)) return previous.value;
  }
  return compute(messages);
}

const hasChapterPart = (message: GramUIMessage): boolean =>
  message.parts.some((part) => part.type === "data-chapter");

/**
 * Updates `chaptersOf` without rescanning when only one top-level assistant message changed in
 * place and carries no chapter markers.
 */
export const incrementalChapters = (
  previous:
    | { readonly messages: readonly GramUIMessage[]; readonly value: readonly Chapter[] }
    | undefined,
  top: readonly GramUIMessage[],
): readonly Chapter[] =>
  keepOnSingleChange(
    previous,
    top,
    (before, after) =>
      before.role === "assistant" &&
      after.role === "assistant" &&
      before.metadata?.parentToolUseId === undefined &&
      after.metadata?.parentToolUseId === undefined &&
      !hasChapterPart(before) &&
      !hasChapterPart(after),
    (list) => {
      const next = chaptersOf(list);
      return previous !== undefined && sameChapters(previous.value, next) ? previous.value : next;
    },
  );

export const basename = (path: string) => path.split(/[\\/]/).pop() ?? path;
