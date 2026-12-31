import {
  FILE_EDIT_VERB,
  fieldsOf,
  visibleText,
  type FileEdit,
  type GramUIMessage,
  type ToolImageData,
} from "@gram/contracts";
import * as Predicate from "effect/Predicate";

import { formatSize } from "@/panels/files/format";

import {
  cutOffByInterrupt,
  isToolPart,
  partEdits,
  readablePart,
  singleMessageChange,
  toolNameOf,
  toolPhase,
  basename,
  type AnyToolPart,
  type MessagePart,
  type ToolPhase,
} from "./parts";
import { retriedCalls } from "./retried-calls";
import { startsSubagent } from "./subagent-calls";
import { formatElapsed } from "./subagent-strip-model";
import { toolLabel } from "./tool-labels";

/** A change an orchestrator's memory tool made, which its run shows as one of its rows. */
export type MemoryWritePart = Extract<MessagePart, { type: "data-memory-write" }>;

/** What a run folds: tool calls, and the memory changes they made. */
export type RunPart = AnyToolPart | MemoryWritePart;

/**
 * Whether a tool call shows a card the embedding app draws for it (`shell.toolCards`): such a
 * call is something to see, so it stays out of runs and of a finished turn's fold.
 */
export type HasCard = (part: AnyToolPart) => boolean;

const NO_CARDS: HasCard = () => false;

type RunKind = "tools" | "subagents";

const runKindOf = (part: RunPart): RunKind =>
  isToolPart(part) && startsSubagent(part) ? "subagents" : "tools";

const groupable = (part: MessagePart, hasCard: HasCard): part is RunPart =>
  (isToolPart(part) && !hasCard(part)) || part.type === "data-memory-write";

/** A run's tool calls, without the memory changes between them. */
export const runCalls = (run: readonly RunPart[]): AnyToolPart[] => run.filter(isToolPart);

const MIN_RUN: Record<RunKind, number> = { tools: 2, subagents: 1 };

export interface ToolRuns {
  /** Each folded run, keyed by the index of its first part. */
  starts: ReadonlyMap<number, readonly RunPart[]>;
  /** Indexes of the parts a run absorbed, which render nothing themselves. */
  absorbed: ReadonlySet<number>;
}

const invisible = (part: MessagePart) =>
  part.type === "step-start" ||
  part.type === "data-tool-image" ||
  (part.type === "reasoning" && part.state !== "streaming");

/**
 * Consecutive tool calls in a message, folded into runs. A memory change sits among them as one of
 * the run's rows, where a card of its own would split the run. Anything else visible between two
 * calls ends a run; invisible markers don't. So do the parts in `apart`, which a closed turn fold
 * holds out of any run. Subagents fold among themselves, and never with other calls; a lone one
 * too, so that nothing shown changes shape when a second one starts.
 *
 * Of a reply still under way (`live`) only its subagents fold, so no other call already shown
 * changes its place or shape.
 */
export function toolRuns(
  parts: readonly MessagePart[],
  apart?: ReadonlySet<number>,
  hasCard: HasCard = NO_CARDS,
  live = false,
): ToolRuns {
  const starts = new Map<number, readonly RunPart[]>();
  const absorbed = new Set<number>();
  let run: RunPart[] = [];
  let indexes: number[] = [];
  const close = () => {
    const kind = run[0] && runKindOf(run[0]);
    if (kind !== undefined && run.length >= MIN_RUN[kind] && !(live && kind === "tools")) {
      starts.set(indexes[0]!, run);
      for (const index of indexes.slice(1)) absorbed.add(index);
    }
    run = [];
    indexes = [];
  };
  parts.forEach((part, index) => {
    if (invisible(part)) return;
    if (apart?.has(index)) return close();
    if (!groupable(part, hasCard)) return close();
    if (run[0] && runKindOf(run[0]) !== runKindOf(part)) close();
    run.push(part);
    indexes.push(index);
  });
  close();
  return { starts, absorbed };
}

/**
 * The images a message's tool calls returned, by tool call id and in the order they arrived. One
 * call reporting the same stored file twice shows it once.
 */
export function toolImagesOf(
  parts: readonly MessagePart[],
): ReadonlyMap<string, readonly ToolImageData[]> {
  const byCall = new Map<string, ToolImageData[]>();
  for (const part of parts) {
    if (part.type !== "data-tool-image") continue;
    const images = byCall.get(part.data.toolCallId) ?? [];
    const { path } = part.data;
    if (path !== undefined && images.some((image) => image.path === path)) continue;
    images.push(part.data);
    byCall.set(part.data.toolCallId, images);
  }
  return byCall;
}

/**
 * What to call one of a tool call's images: the file the call read, and otherwise the tool. The
 * stored copy is named by content hash, which tells a reader nothing.
 */
export const toolImageName = (part: AnyToolPart, index: number, count: number): string => {
  const input = fieldsOf(part.input);
  const path = input.get("file_path") ?? input.get("path");
  const name =
    typeof path === "string" && basename(path) !== ""
      ? basename(path)
      : `${toolNameOf(part)} image`;
  return count > 1 ? `${name} (${index + 1} of ${count})` : name;
};

/** What stands in for a tool's image that can't be shown, and why. */
export const missingToolImageLabel = (
  image: ToolImageData,
  problem: "unstored" | "gone",
): string => {
  if (problem === "gone") return "Image no longer available";
  return image.size > 5 * 1024 * 1024
    ? `Image too large to preview · ${formatSize(image.size)}`
    : `Image can't be previewed · ${image.mediaType}`;
};

type StepKind = "command" | "read" | "edit" | "memory" | "search" | "web" | "other";

const KIND_OF: Record<string, StepKind> = {
  Bash: "command",
  Read: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Glob: "search",
  Grep: "search",
  WebFetch: "web",
  WebSearch: "web",
};

const MEMORY_CHANGE = /^mcp__gram__memory_(write|append|edit|delete)$/;

const kindOf = (part: AnyToolPart): StepKind => {
  const name = toolNameOf(part);
  return KIND_OF[name] ?? (MEMORY_CHANGE.test(name) ? "memory" : "other");
};

const KIND_ORDER: readonly StepKind[] = [
  "edit",
  "memory",
  "command",
  "read",
  "search",
  "web",
  "other",
];

const PHRASE: Record<StepKind, (count: number) => string> = {
  command: (n) => (n === 1 ? "ran 1 command" : `ran ${n} commands`),
  read: (n) => (n === 1 ? "read 1 file" : `read ${n} files`),
  edit: (n) => (n === 1 ? "made 1 edit" : `made ${n} edits`),
  memory: () => "updated memory",
  search: (n) => (n === 1 ? "searched once" : `searched ${n} times`),
  web: (n) => (n === 1 ? "made 1 web lookup" : `made ${n} web lookups`),
  other: (n) => (n === 1 ? "used 1 tool" : `used ${n} tools`),
};

/** The files a run's calls changed, in order; a call that doesn't say which adds none. */
export const runEdits = (run: readonly RunPart[]): FileEdit[] => runCalls(run).flatMap(partEdits);

const NAMED_FILES = 2;

function editPhrase(edits: readonly FileEdit[]): string {
  const names = [...new Set(edits.map((edit) => basename(edit.movedTo ?? edit.path)))];
  const kinds = new Set(edits.map((edit) => edit.kind));
  const verb = (kinds.size === 1 ? FILE_EDIT_VERB[edits[0]!.kind].done : "Edited").toLowerCase();
  return names.length <= NAMED_FILES
    ? `${verb} ${names.join(", ")}`
    : `${verb} ${names.length} files`;
}

/**
 * "Edited retry.ts, ran 2 commands, read 2 files": what a run did, edits first and named by file.
 * An edit call that doesn't say which files it changed is counted instead.
 */
export function runSummary(run: readonly RunPart[]): string {
  const counts = new Map<StepKind, number>();
  const edits: FileEdit[] = [];
  for (const part of runCalls(run)) {
    const kind = kindOf(part);
    const files = kind === "edit" ? partEdits(part) : [];
    if (files.length > 0) {
      edits.push(...files);
      continue;
    }
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const text = KIND_ORDER.flatMap((kind) => {
    const count = counts.get(kind);
    const phrases = count === undefined ? [] : [PHRASE[kind](count)];
    return kind === "edit" && edits.length > 0 ? [editPhrase(edits), ...phrases] : phrases;
  }).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const visibleLabel = (text: string | undefined) => {
  if (text === undefined) return undefined;
  const clean = visibleText(text)
    .replace(/[\u{E0000}-\u{E007F}\u3164\u2800\u115F\u1160\uFFA0]|\p{Variation_Selector}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean === "" ? undefined : clean;
};

export const toolInputField = (input: unknown, key: string): string | undefined => {
  const value = Predicate.hasProperty(input, key) ? input[key] : undefined;
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
};

/**
 * One tool call in a few words, for the line that names the step in progress. While its input still
 * streams in, a command is not yet given up for the description that follows it.
 */
export function toolDetail(part: AnyToolPart): string | undefined {
  const { input } = readablePart(part);
  const field = (key: string) => toolInputField(input, key);
  const path = field("file_path") ?? field("notebook_path") ?? field("filePath") ?? field("path");
  const queries = Predicate.hasProperty(input, "queries") ? input.queries : undefined;
  return (
    (toolNameOf(part).includes("browser_") ? visibleLabel(field("actionSummary")) : undefined) ??
    (part.state === "input-streaming" ? undefined : field("description")) ??
    field("command") ??
    (kindOf(part) === "search" ? field("pattern") : undefined) ??
    (path === undefined ? undefined : basename(path)) ??
    field("query") ??
    (toolNameOf(part) === "WebSearch" && Array.isArray(queries)
      ? queries
          .filter((query): query is string => typeof query === "string" && query !== "")
          .join(" · ") || undefined
      : undefined) ??
    field("url") ??
    field("pattern")
  );
}

export function stepLabel(part: AnyToolPart): string {
  const name = toolLabel(toolNameOf(part), "running", part.title).label;
  const detail = toolDetail(part);
  if (detail === undefined) return name;
  return toolInputField(part.input, "description") === detail ||
    toolInputField(part.input, "actionSummary") === detail
    ? detail
    : `${name} ${detail.split("\n")[0]}`;
}

export interface RunState {
  /** The call still in flight, which the collapsed line names instead of the summary. */
  active: AnyToolPart | undefined;
  /** The call held at the user's approval card, which the collapsed line names first. */
  waiting: AnyToolPart | undefined;
  failed: number;
  /** Calls stopped before they finished, other than by an interrupt. */
  cancelled: number;
  /** Calls an interrupt cut off: stopped, not failed, and declined by nobody. */
  interrupted: number;
  /** A call is waiting on the user, so the run starts open. */
  awaiting: boolean;
}

const NO_CALLS: ReadonlySet<string> = new Set();

const cutOff = (part: AnyToolPart) =>
  part.state === "output-error" && cutOffByInterrupt(part.errorText);

/**
 * Where a run stands. `pendingApprovals` holds the call ids the user's approval cards are about: a
 * call the agent started and still asks about waits, rather than runs. A call in `retried`
 * (`retriedCalls`) worked in the end, so it isn't counted as failed.
 */
export function runState(
  parts: readonly RunPart[],
  pendingApprovals: ReadonlySet<string> = NO_CALLS,
  retried: ReadonlySet<string> = NO_CALLS,
): RunState {
  const run = runCalls(parts);
  const phases = run.map((part) => {
    const phase = toolPhase(
      part.state,
      part.state === "output-error" ? part.errorText : undefined,
      part.state === "output-available" && part.preliminary === true,
    );
    return (phase === "running" || phase === "pending") && pendingApprovals.has(part.toolCallId)
      ? "awaiting"
      : phase;
  });
  const activeIndex = phases.findLastIndex((phase) => phase === "running" || phase === "pending");
  const waitingIndex = phases.findIndex((phase) => phase === "awaiting");
  return {
    active: activeIndex === -1 ? undefined : run[activeIndex],
    waiting: waitingIndex === -1 ? undefined : run[waitingIndex],
    failed: phases.filter((phase, i) => phase === "error" && !retried.has(run[i]!.toolCallId))
      .length,
    cancelled: phases.filter((phase, i) => phase === "cancelled" && !cutOff(run[i]!)).length,
    interrupted: phases.filter((phase, i) => phase === "cancelled" && cutOff(run[i]!)).length,
    awaiting: phases.includes("awaiting"),
  };
}

export type TurnFoldState = "running" | "worked" | "failed" | "stopped";

/** What a turn's fold row says. */
export interface TurnSummary {
  state: TurnFoldState;
  /** Epoch ms; absent when the turn's prompt doesn't say. */
  startedAt: number | undefined;
  /** Epoch ms; absent while it runs and on a turn older than `MessageMetadata.turnEnd`. */
  endedAt: number | undefined;
  tools: number;
  failed: number;
}

/**
 * What a turn's fold does to one of its replies. The subagents behind one bar stay together, out of
 * the fold, for as long as one of them works: the bar would otherwise lose the finished ones one by
 * one, under a reader who has it open.
 */
export interface MessageFold {
  /** The turn's id, or for a prompt that has none its message's. */
  turn: string;
  /** The parts a closed fold doesn't draw. */
  hidden: ReadonlySet<number>;
  /** The parts a closed fold keeps out of tool runs: `hidden`, and what stays out as its own card. */
  apart: ReadonlySet<number>;
  /** Offered tasks, drawn under the reply rather than where the agent offered them. */
  under: ReadonlySet<number>;
  /** A closed fold leaves nothing of this reply, not even its actions. */
  empty: boolean;
  /** On a turn's first reply, when there is anything to fold: its row. */
  row: TurnSummary | undefined;
}

const NO_PARTS: ReadonlySet<number> = new Set();
const NOTHING_WORKING: ReadonlySet<string> = new Set();

const phaseOf = (part: AnyToolPart) =>
  toolPhase(
    part.state,
    part.state === "output-error" ? part.errorText : undefined,
    part.state === "output-available" && part.preliminary === true,
  );

const SETTLED: ReadonlySet<ToolPhase> = new Set(["done", "cancelled", "denied"]);
const SETTLING: ReadonlySet<ToolPhase> = new Set(["pending", "running", "awaiting"]);

const foldable = (part: MessagePart, retried: ReadonlySet<string>) =>
  ((part.type === "text" || part.type === "reasoning") && part.state !== "streaming") ||
  part.type === "data-chapter" ||
  part.type === "data-memory-write" ||
  (isToolPart(part) && (SETTLED.has(phaseOf(part)) || retried.has(part.toolCallId)));

const SILENT: ReadonlySet<MessagePart["type"]> = new Set([
  "step-start",
  "data-tool-image",
  "data-subagent-usage",
]);

const said = (part: MessagePart) => part.type === "text" && part.text.trim() !== "";

function lastWordsStart(parts: readonly MessagePart[]): number {
  let start = parts.findLastIndex(said);
  for (let i = start - 1; i >= 0; i--) {
    const part = parts[i]!;
    if (said(part)) start = i;
    else if (part.type !== "text" && !invisible(part)) break;
  }
  return start;
}

function linesHidden(reply: GramUIMessage, hidden: ReadonlySet<number>): number {
  const drawn = (i: number) => !invisible(reply.parts[i]!);
  const shown = new Set([...reply.parts.keys()].filter((i) => !hidden.has(i) && drawn(i)));
  const { absorbed } = toolRuns(reply.parts, shown);
  return [...hidden].filter((i) => drawn(i) && !absorbed.has(i)).length;
}

function barsAtWork(
  parts: readonly MessagePart[],
  settled: (part: AnyToolPart) => boolean,
  hasCard: HasCard,
): ReadonlySet<number> {
  const { starts } = toolRuns(parts, undefined, hasCard, true);
  const bars = [...starts.values()].map(runCalls);
  return new Set(
    bars.flatMap((bar) => (bar.every(settled) ? [] : bar.map((part) => parts.indexOf(part)))),
  );
}

const MIN_FOLD = 2;

const stateOf = (replies: readonly GramUIMessage[]): TurnFoldState => {
  switch (replies.findLast((reply) => reply.metadata?.turnEnd)?.metadata?.turnEnd?.reason) {
    case "error":
      return "failed";
    case "interrupted":
    case "maxTurns":
      return "stopped";
    case "completed":
      return "worked";
    default:
      return replies.some((reply) => reply.parts.some((p) => p.type === "data-agent-error"))
        ? "failed"
        : "worked";
  }
};

function foldTurn(
  turn: string,
  replies: readonly GramUIMessage[],
  startedAt: number | undefined,
  live: boolean,
  working: ReadonlySet<string>,
  folds: Map<string, MessageFold>,
  hasCard: HasCard,
) {
  const ended = replies.findLast((reply) => reply.metadata?.turnEnd)?.metadata?.turnEnd;
  const running = live && ended === undefined;
  const lastSaid = replies.findLastIndex((reply) => reply.parts.some(said));
  const wordsStart = lastSaid === -1 ? -1 : lastWordsStart(replies[lastSaid]!.parts);
  const wordsEnd = lastSaid === -1 ? -1 : replies[lastSaid]!.parts.findLastIndex(said);
  const current = (reply: number, part: number) => {
    if (running)
      return lastSaid === -1 || reply > lastSaid || (reply === lastSaid && part >= wordsStart);
    return reply === lastSaid && part >= wordsStart && part <= wordsEnd;
  };

  let tools = 0;
  let failed = 0;
  const shapes = replies.map((reply, r) => {
    const hidden = new Set<number>();
    const apart = new Set<number>();
    const under = new Set<number>();
    const retried = retriedCalls(reply.parts);
    const together = barsAtWork(
      reply.parts,
      (part) => !SETTLING.has(phaseOf(part)) && !working.has(part.toolCallId),
      hasCard,
    );
    let kept = false;
    reply.parts.forEach((part, i) => {
      if (isToolPart(part)) {
        tools++;
        const phase = phaseOf(part);
        const broke = phase === "error" && !retried.has(part.toolCallId);
        if (broke) failed++;
        if ((broke || phase === "awaiting") && !together.has(i)) apart.add(i);
      }
      if (part.type === "data-task-chip") under.add(i);
      const held =
        together.has(i) || (isToolPart(part) && (working.has(part.toolCallId) || hasCard(part)));
      if (foldable(part, retried) && !held && !current(r, i)) {
        hidden.add(i);
        apart.add(i);
      } else if (!SILENT.has(part.type)) {
        kept = true;
      }
    });
    return { reply, hidden, apart, under, kept };
  });
  const lines = shapes.reduce((sum, { reply, hidden }) => sum + linesHidden(reply, hidden), 0);
  if (lines < MIN_FOLD) {
    for (const { reply, under } of shapes) {
      if (under.size === 0) continue;
      const nothing = { hidden: NO_PARTS, apart: NO_PARTS, empty: false, row: undefined };
      folds.set(reply.id, { turn, under, ...nothing });
    }
    return;
  }
  const state = running ? "running" : stateOf(replies);
  const summary = { state, startedAt, endedAt: ended?.at, tools, failed };
  shapes.forEach(({ reply, hidden, apart, under, kept }, r) => {
    const row = r === 0 ? summary : undefined;
    if (hidden.size === 0 && under.size === 0 && row === undefined) return;
    const empty = !kept && row === undefined && r < replies.length - 1;
    folds.set(reply.id, { turn, hidden, apart, under, empty, row });
  });
}

interface TurnFoldsEntry {
  readonly id: string;
  readonly startedAt: number | undefined;
  readonly replies: readonly GramUIMessage[];
}

/** Snapshot kept across frames so `incrementalTurnFolds` only refolds a streaming reply's turn. */
export interface TurnFoldsCache {
  readonly messages: readonly GramUIMessage[];
  readonly inProgress: boolean;
  readonly working: ReadonlySet<string>;
  readonly hasCard: HasCard;
  readonly folds: ReadonlyMap<string, MessageFold>;
  readonly lastTurn: TurnFoldsEntry | undefined;
}

/** The turn still running among `cache`'s folds, once it has a row. */
export const runningTurnOf = (cache: TurnFoldsCache | undefined): string | undefined => {
  const first = cache?.lastTurn?.replies[0];
  const running = first !== undefined && cache?.folds.get(first.id)?.row?.state === "running";
  return running ? cache?.lastTurn?.id : undefined;
};

const sameOptionalFold = (a: MessageFold | undefined, b: MessageFold | undefined) =>
  a === b || (a !== undefined && b !== undefined && sameFold(a, b));

function groupTurns(messages: readonly GramUIMessage[]) {
  const turns = new Map<string, { replies: GramUIMessage[]; startedAt: number | undefined }>();
  let current: string | undefined;
  const turnOf = (id: string) => {
    let turn = turns.get(id);
    if (turn === undefined) {
      turn = { replies: [], startedAt: undefined };
      turns.set(id, turn);
    }
    return turn;
  };
  for (const message of messages) {
    if (message.metadata?.parentToolUseId !== undefined) continue;
    if (message.role === "user") {
      current = message.metadata?.turnId ?? message.id;
      turnOf(current).startedAt ??= message.metadata?.createdAt;
      continue;
    }
    if (message.role !== "assistant") continue;
    const ended = current !== undefined && turns.get(current)?.replies.at(-1)?.metadata?.turnEnd;
    if (ended || message.metadata?.initiator === "agent") current = message.id;
    const id = message.metadata?.turnId ?? current;
    if (id === undefined) continue;
    turnOf(id).replies.push(message);
  }
  return turns;
}

function foldAllTurns(
  messages: readonly GramUIMessage[],
  inProgress: boolean,
  working: ReadonlySet<string>,
  hasCard: HasCard,
): { folds: ReadonlyMap<string, MessageFold>; lastTurn: TurnFoldsEntry | undefined } {
  const turns = groupTurns(messages);
  const latest = [...turns.keys()].at(-1);
  const folds = new Map<string, MessageFold>();
  for (const [id, { replies, startedAt }] of turns) {
    if (replies.length === 0) continue;
    const start = startedAt ?? replies[0]!.metadata?.createdAt;
    foldTurn(id, replies, start, inProgress && id === latest, working, folds, hasCard);
  }
  const latestEntry = latest === undefined ? undefined : turns.get(latest);
  const lastTurn =
    latest !== undefined && latestEntry !== undefined && latestEntry.replies.length > 0
      ? { id: latest, startedAt: latestEntry.startedAt, replies: latestEntry.replies }
      : undefined;
  return { folds, lastTurn };
}

/**
 * How each finished turn folds to one row, keyed by reply: everything between the prompt and the
 * reply's last words, leaving out what must stay in view (`foldable`). `inProgress` says the
 * thread's latest turn is still going, when only what's finished folds: the step under way stays.
 * `working` names tool calls that returned but go on, a subagent running in the background say.
 */
export const turnFolds = (
  messages: readonly GramUIMessage[],
  inProgress: boolean,
  working: ReadonlySet<string> = NOTHING_WORKING,
  hasCard: HasCard = NO_CARDS,
): ReadonlyMap<string, MessageFold> => foldAllTurns(messages, inProgress, working, hasCard).folds;

/**
 * Like `turnFolds` followed by `reuseFolds`, but when only the latest reply of the last turn
 * changed in place (a streamed text or part delta) only that turn is refolded, leaving earlier
 * turns untouched and keeping the fold map's identity when nothing in the last turn changed.
 */
export function incrementalTurnFolds(
  cache: TurnFoldsCache | undefined,
  messages: readonly GramUIMessage[],
  inProgress: boolean,
  working: ReadonlySet<string> = NOTHING_WORKING,
  hasCard: HasCard = NO_CARDS,
): TurnFoldsCache {
  if (
    cache !== undefined &&
    cache.inProgress === inProgress &&
    cache.working === working &&
    cache.hasCard === hasCard
  ) {
    if (cache.messages === messages) return cache;
    const change = singleMessageChange(cache.messages, messages);
    if (
      change !== undefined &&
      change.index === messages.length - 1 &&
      cache.lastTurn !== undefined &&
      cache.lastTurn.replies.at(-1) === change.before &&
      change.before.role === "assistant" &&
      change.after.role === "assistant" &&
      change.before.metadata?.parentToolUseId === undefined &&
      change.after.metadata?.parentToolUseId === undefined &&
      change.before.metadata?.turnId === change.after.metadata?.turnId &&
      change.before.metadata?.initiator === change.after.metadata?.initiator &&
      change.before.metadata?.createdAt === change.after.metadata?.createdAt &&
      change.before.metadata?.turnEnd === change.after.metadata?.turnEnd
    ) {
      const nextReplies = cache.lastTurn.replies.with(
        cache.lastTurn.replies.length - 1,
        change.after,
      );
      const start = cache.lastTurn.startedAt ?? nextReplies[0]!.metadata?.createdAt;
      const tailFolds = new Map<string, MessageFold>();
      foldTurn(cache.lastTurn.id, nextReplies, start, inProgress, working, tailFolds, hasCard);
      let folds = cache.folds;
      if (
        nextReplies.some(
          (reply) => !sameOptionalFold(cache.folds.get(reply.id), tailFolds.get(reply.id)),
        )
      ) {
        const updated = new Map(cache.folds);
        for (const reply of nextReplies) {
          const prevFold = cache.folds.get(reply.id);
          const nextFold = tailFolds.get(reply.id);
          if (nextFold === undefined) updated.delete(reply.id);
          else updated.set(reply.id, sameOptionalFold(prevFold, nextFold) ? prevFold! : nextFold);
        }
        folds = updated;
      }
      return {
        messages,
        inProgress,
        working,
        hasCard,
        folds,
        lastTurn: { ...cache.lastTurn, replies: nextReplies },
      };
    }
  }
  const { folds: built, lastTurn } = foldAllTurns(messages, inProgress, working, hasCard);
  const folds = cache === undefined ? built : reuseFolds(cache.folds, built);
  return { messages, inProgress, working, hasCard, folds, lastTurn };
}

const sameParts = (a: ReadonlySet<number>, b: ReadonlySet<number>) =>
  a.size === b.size && [...a].every((index) => b.has(index));

const sameRow = (a: TurnSummary | undefined, b: TurnSummary | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.state === b.state &&
    a.startedAt === b.startedAt &&
    a.endedAt === b.endedAt &&
    a.tools === b.tools &&
    a.failed === b.failed);

const sameFold = (a: MessageFold, b: MessageFold) =>
  a.turn === b.turn &&
  a.empty === b.empty &&
  sameRow(a.row, b.row) &&
  sameParts(a.hidden, b.hidden) &&
  sameParts(a.apart, b.apart) &&
  sameParts(a.under, b.under);

/**
 * `next` with each fold that hasn't changed kept from `previous`: rebuilt on every streamed frame,
 * but a row's memo only sees a new fold when there is something new to draw.
 */
export function reuseFolds(
  previous: ReadonlyMap<string, MessageFold>,
  next: ReadonlyMap<string, MessageFold>,
): ReadonlyMap<string, MessageFold> {
  let reusedAll = previous.size === next.size;
  const entries: Array<[string, MessageFold]> = [];
  for (const [id, fold] of next) {
    const kept = previous.get(id);
    if (kept !== undefined && sameFold(kept, fold)) {
      entries.push([id, kept]);
    } else {
      reusedAll = false;
      entries.push([id, fold]);
    }
  }
  return reusedAll ? previous : new Map(entries);
}

const FOLD_VERB: Record<TurnFoldState, readonly [word: string, joined: string]> = {
  running: ["Working", "Working for"],
  worked: ["Worked", "Worked for"],
  failed: ["Failed", "Failed after"],
  stopped: ["Stopped", "Stopped after"],
};

const SHORTEST_SHOWN_MS = 1000;

/**
 * `Worked for 3m 05s · 5 tools`. A turn without an end time, or one that took under a second so
 * far, says `Worked · 5 tools`: a running row gains its clock once there is a second to count.
 */
export function turnFoldLabel(turn: TurnSummary, now: number): string {
  const end = turn.state === "running" ? now : turn.endedAt;
  const [word, joined] = FOLD_VERB[turn.state];
  const elapsed =
    turn.startedAt === undefined || end === undefined ? undefined : end - turn.startedAt;
  const lead =
    elapsed === undefined || elapsed < SHORTEST_SHOWN_MS
      ? word
      : `${joined} ${formatElapsed(elapsed)}`;
  if (turn.tools === 0) return lead;
  return `${lead} · ${turn.tools === 1 ? "1 tool" : `${turn.tools} tools`}`;
}
