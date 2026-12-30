import {
  closingWords,
  endedUnanswered,
  isReplyReminder,
  lastTurnOf,
  type SubagentUsageData,
  type GramUIMessage,
  type ThreadId,
  type TurnId,
  type TurnUndoData,
  sendsReplies,
} from "@gram/contracts";
import {
  measureElement,
  useVirtualizer,
  type VirtualItem,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useMarkdown } from "@/components/ai-elements/markdown-loader";
import { agentLabel } from "@/agents/agent-label";
import { useShortcut } from "@/keyboard/registry";
import { useLayoutSync, useSubscription } from "@/lib/effects";
import { useStable } from "@/lib/use-stable";
import { heldReadingPlace, holdReadingPlace, releaseReadingPlace } from "@/settings/leave-settings";
import { cn } from "@/lib/utils";
import { useOrchestratorStreamContext } from "@/orchestration/stream-context";
import { lazyPart } from "@/lib/lazy-part";
import { rowKey } from "@/stores/outgoing";
import { useThreadsStore } from "@/stores/threads";
import { isFoldOpen, useTurnFolds } from "@/stores/turn-folds";

import { CompactingLine } from "./compaction-marker";
import { StartingProgress } from "./starting-progress";
import { StopReceiptLine, useStopReceipt } from "./stop-receipt";
import { startingSteps } from "./starting-progress-model";
import { EmptyThread } from "./empty-thread";
import { HOLD_UNDER_POINTER } from "./hold-under-pointer";
import { incrementalRetryHidden } from "./attempt-model";
import { isToolPart, type Chapter } from "./parts";
import {
  EarlierRow,
  FollowingLive,
  JUMP_PILL,
  JumpLabel,
  Row,
  TranscriptProviders,
  UnreadDivider,
  useTranscriptProvided,
} from "./transcript-row";
import { runningSubagents, type RunningSubagent } from "./subagent-strip-model";
import type { ScrollAnchor } from "./scroll-anchor";
import { ConversationRail } from "./table-of-contents";
import { showsInConversation } from "./conversation-only";
import { showsRowInSimple } from "./simple-view";
import { SilentTurnLine } from "./silent-turn-line";
import { useTranscriptView } from "./transcript-view";
import { keepRows, NOTHING_KEPT } from "./kept-rows";
import {
  incrementalTurnFolds,
  runningTurnOf,
  type MessageFold,
  type TurnFoldsCache,
} from "./tool-group-model";
import { useHasHostCard } from "./tool-cards";
import { useWaitLine, WaitLine } from "./wait-line";
import { WorkingLine } from "./working-line";
import {
  beginScrollGesture,
  consumeScrollGesture,
  createEndWatch,
  holdStill,
  scrollOwner,
  type ScrollGesture,
} from "./transcript-scroll";

const TURN_IN_PROGRESS = new Set(["starting", "running", "needsApproval", "needsInput"]);

const WORKING = new Set(["starting", "running"]);

const CURRENT_BOTTOM_TOLERANCE = 1.5;

const EARLIER_THRESHOLD = 600;
const EARLIER_ROW = 40;
const FADE_PX = 24;
const REVEAL_SETTLE_FRAMES = 12;
const RETURN_SETTLE_MS = 2000;
const COMPACTING_ROW = 40;

const NO_SUBAGENTS: ReadonlyMap<string, readonly GramUIMessage[]> = new Map();
const NO_SUBAGENT_USAGE: ReadonlyMap<string, SubagentUsageData> = new Map();
const NOT_STREAMING: ReadonlySet<string> = new Set();
const NO_FOLDS: ReadonlyMap<string, MessageFold> = new Map();
const NO_CLOSINGS: ReadonlyMap<string, number> = new Map();

const sameIds = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

const hasSubagentTool = (message: GramUIMessage) =>
  message.parts.some(
    (part) =>
      part.type === "tool-Task" ||
      part.type === "tool-Agent" ||
      (part.type === "dynamic-tool" && part.toolName === "task"),
  );

/**
 * A first guess at a row's height before it's measured: collapsed tool cards, and text by length.
 * Close guesses keep scrolling into unmeasured history from jumping as rows correct their size.
 */
export function estimateRowHeight(message: GramUIMessage, closed?: MessageFold): number {
  const key = closed ?? message;
  const cached = estimates.get(key);
  if (cached !== undefined) return cached;
  if (closed?.empty === true) return 0;
  let height = message.role === "user" ? 56 : 48;
  for (const [index, part] of message.parts.entries()) {
    if (closed?.hidden.has(index) === true) continue;
    if (isToolPart(part)) height += 40;
    else if (part.type === "text")
      height += 22 * (part.text.split("\n").length + part.text.length / 90);
    else if (part.type === "reasoning") height += 36;
  }
  const estimate = Math.round(height);
  estimates.set(key, estimate);
  return estimate;
}

const estimates = new WeakMap<GramUIMessage | MessageFold, number>();

export interface JumpRequest {
  index: number;
  /** Outline requests retain an ID so a pending request survives history changes safely. */
  messageId?: string | undefined;
  /** Changes on every request so jumping to the same chapter twice still scrolls. */
  nonce: number;
  /** A tool card in that row to bring to the top and focus, once the row has rendered. */
  toolCallId?: string | undefined;
  /** The cards `toolCallId`'s is nested in, outermost first, opened on the way to it. */
  ancestors?: readonly string[] | undefined;
}

/**
 * One step toward the last card of `chain`, each nested in the one before: opens the first closed
 * card on the way, or brings the last to the top and focuses it. False while a card isn't rendered
 * yet or has just been opened, so the caller tries again a frame later.
 */
export function revealCard(root: ParentNode, chain: readonly string[]): boolean {
  for (const [i, id] of chain.entries()) {
    const card = root.querySelector<HTMLElement>(`[data-tool-call-id=${JSON.stringify(id)}]`);
    if (!card) return false;
    const trigger = card.querySelector<HTMLElement>("button");
    if (i < chain.length - 1) {
      if (trigger && !trigger.hasAttribute("data-panel-open")) {
        trigger.click();
        return false;
      }
      continue;
    }
    card.scrollIntoView({ block: "start" });
    trigger?.focus({ preventScroll: true });
    return true;
  }
  return false;
}

/** Where to put the transcript back to: Esc in find, to where it stood when find opened. */
export interface ScrollRestore {
  readonly anchor: ScrollAnchor;
  /** Changes on every request. */
  readonly nonce: number;
}

const jobCards = lazyPart(() => import("./job-card"));

/** The scroller of `threadId`'s transcript, in the focused pane if it is in two. */
export function transcriptScroller(threadId: string): HTMLElement | undefined {
  const views = [
    ...document.querySelectorAll<HTMLElement>(`[data-thread-view=${JSON.stringify(threadId)}]`),
  ];
  const view = views.find((each) => each.dataset.focused === "true") ?? views[0];
  return view?.querySelector<HTMLElement>("[data-transcript]") ?? undefined;
}

const NO_MESSAGES: readonly GramUIMessage[] = [];

export function Transcript({
  threadId,
  loading: loadingMessages,
  slow = false,
  messages: loadedMessages,
  subagents,
  subagentUsage,
  runningSubagentRuns,
  streamingIds,
  turnEnds,
  turnUndos = NO_TURN_UNDOS,
  animate,
  jump,
  chapters = [],
  onChapterJump,
  reveal,
  restore,
  flashId,
  earlier = false,
  loadingEarlier = false,
  earlierFailed = false,
  onLoadEarlier,
  live = false,
  unreadFrom,
  outgoing = NO_MESSAGES,
}: {
  threadId: ThreadId;
  loading: boolean;
  /** The server is slow to bring the conversation up and it is being asked again. */
  slow?: boolean | undefined;
  messages: readonly GramUIMessage[];
  subagents: ReadonlyMap<string, readonly GramUIMessage[]>;
  /** The latest counts for each subagent run, keyed by its tool call id. */
  subagentUsage: ReadonlyMap<string, SubagentUsageData>;
  /** Precomputed running subagents when the caller already derived them for the strip. */
  runningSubagentRuns?: readonly RunningSubagent[] | undefined;
  streamingIds: ReadonlySet<string>;
  /** Each finished turn's last reply, by message id; see `turnEndMessages`. */
  turnEnds: ReadonlyMap<string, TurnId>;
  /** Each turn's undo receipt, by the turn it undid; see `turnUndos`. */
  turnUndos?: ReadonlyMap<TurnId, TurnUndoData>;
  /** Only the focused pane animates streaming text. */
  animate: boolean;
  jump: JumpRequest | undefined;
  chapters?: readonly Chapter[];
  onChapterJump?: (messageId: string) => void;
  /** A search hit to scroll to the middle of the view. */
  reveal?: JumpRequest | undefined;
  /** Where to scroll back to, e.g. as find closes with Esc. */
  restore?: ScrollRestore | undefined;
  /** A message to highlight briefly, e.g. the search hit just scrolled to. */
  flashId?: string | undefined;
  /** The thread has older history than `messages`, which `onLoadEarlier` pages in. */
  earlier?: boolean | undefined;
  loadingEarlier?: boolean | undefined;
  /** The last page failed; only the button asks again, with `retry`. */
  earlierFailed?: boolean | undefined;
  onLoadEarlier?: ((retry?: boolean) => void) | undefined;
  /**
   * A worker's transcript: while its turn runs, a "Following live" pill says the view keeps up,
   * and scrolling up turns it into "Jump to live".
   */
  live?: boolean | undefined;
  /** Messages this window is sending, drawn after the rest (`outgoingMessage`). */
  outgoing?: readonly GramUIMessage[] | undefined;
  /** The first message the user hasn't seen, which a "New" line goes over; see `firstUnseen`. */
  unreadFrom?: string | undefined;
}) {
  "use no memo";
  const markdown = useMarkdown(!loadingMessages);
  const markdownPending =
    markdown.module === undefined && markdown.failed === undefined && markdown.plain === undefined;
  const loading = loadingMessages || markdownPending;
  const messages = markdownPending ? NO_MESSAGES : loadedMessages;
  const rows = useMemo(
    () => (outgoing.length === 0 || loading ? messages : [...messages, ...outgoing]),
    [messages, outgoing, loading],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [isFollowing, setIsFollowing] = useState(true);
  const manualGesture = useRef<ScrollGesture>(undefined);
  const layoutRevision = useRef(0);
  const scrollbarPointer = useRef<{ id: number; y: number }>(undefined);
  const touchPosition = useRef<{ id: number; y: number }>(undefined);
  const lastScrollTop = useRef(0);
  const [endWatch] = useState(createEndWatch);
  const [pressing, setPressing] = useState(false);
  const [readerPaused, setReaderPaused] = useState(false);
  const [scrolledEnd, setScrolledEnd] = useState(true);
  const held = useRef<string>(undefined);
  const jobs = useThreadsStore((s) => s.byId[threadId]?.thread.jobs);
  const cards = jobCards.useModule(!!jobs?.length);
  const placements = useMemo(() => cards?.jobsByMessage(messages, jobs), [cards, messages, jobs]);
  const inProgress = useThreadsStore((s) => TURN_IN_PROGRESS.has(s.byId[threadId]?.status ?? ""));
  const compaction = useThreadsStore((s) => s.byId[threadId]?.compaction);
  const orchestratedStream = useOrchestratorStreamContext() !== undefined;
  const startStatus = useThreadsStore((s) => s.byId[threadId]?.status);
  const startCheckout = useThreadsStore((s) => s.byId[threadId]?.thread.checkout);
  const startAgent = useThreadsStore((s) => s.byId[threadId]?.thread.model.agent);
  const startActivity = useThreadsStore(
    (s) => s.byId[threadId]?.activity ?? s.statusDetail[threadId],
  );
  const startSteps = useMemo(
    () =>
      orchestratedStream
        ? undefined
        : startingSteps({
            status: startStatus,
            checkout: startCheckout,
            agent: agentLabel(startAgent ?? "claude"),
            activity: startActivity,
            messages,
          }),
    [orchestratedStream, startStatus, startCheckout, startAgent, startActivity, messages],
  );
  const [compactingRow, setCompactingRow] = useState(COMPACTING_ROW);
  const measureCompacting = useCallback((element: HTMLDivElement | null) => {
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setCompactingRow(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const stopReceipt = useStopReceipt(threadId);
  const waitLine = useWaitLine(threadId);
  const { conversationOnly, simple, showDetails } = useTranscriptView();
  const working = useThreadsStore(
    (s) => conversationOnly && WORKING.has(s.byId[threadId]?.status ?? ""),
  );
  const compactingLine = conversationOnly ? undefined : compaction;
  const startLine = conversationOnly ? undefined : startSteps;
  const stopLine = conversationOnly && !simple ? undefined : stopReceipt;
  const closings = useMemo(
    () => (simple ? closingWords(messages, inProgress) : NO_CLOSINGS),
    [simple, messages, inProgress],
  );
  const remindedToAnswer = useThreadsStore((s) => {
    const thread = s.byId[threadId]?.thread;
    return thread !== undefined && sendsReplies(thread);
  });
  const stream = useOrchestratorStreamContext();
  const orchestrated = stream !== undefined;
  const background = useThreadsStore((s) => s.byId[threadId]?.background);
  const hasCard = useHasHostCard();
  const drawsRow = (message: GramUIMessage) =>
    simple
      ? showsRowInSimple(message, closings.get(message.id), hasCard) ||
        stream?.plan.extras.has(message.id) === true
      : !conversationOnly || showsInConversation(message);
  const workingCalls = useStable(
    useMemo(() => {
      const runs =
        runningSubagentRuns ??
        runningSubagents({
          top: messages,
          children: subagents,
          usage: subagentUsage,
          streamingIds,
        });
      const ids = new Set<string>();
      for (const run of runs) ids.add(run.toolCallId);
      if (background !== undefined) {
        for (const task of background) {
          if (task.toolCallId !== undefined) ids.add(task.toolCallId);
        }
      }
      return ids;
    }, [runningSubagentRuns, messages, subagents, subagentUsage, streamingIds, background]),
    sameIds,
  );
  const unanswered = useMemo(
    () => simple && !inProgress && !waitLine && stopLine === undefined && endedUnanswered(messages),
    [simple, inProgress, waitLine, stopLine, messages],
  );
  const behindTheScenes = workingCalls.size > 0 || (background?.length ?? 0) > 0;
  const silentLine = unanswered && !behindTheScenes;
  const workingSince =
    working || (unanswered && behindTheScenes)
      ? (loadedMessages.findLast((message) => message.role === "user")?.metadata?.createdAt ?? 0)
      : undefined;
  const tailLine =
    compactingLine !== undefined ||
    startLine !== undefined ||
    stopLine !== undefined ||
    waitLine ||
    silentLine ||
    workingSince !== undefined;
  const endRoom = FADE_PX + (tailLine ? compactingRow : 0);
  const foldCacheRef = useRef<TurnFoldsCache | undefined>(undefined);
  const foldCache = useMemo(
    () =>
      orchestrated || conversationOnly
        ? undefined
        : incrementalTurnFolds(foldCacheRef.current, messages, inProgress, workingCalls, hasCard),
    [messages, inProgress, orchestrated, conversationOnly, workingCalls, hasCard],
  );
  const folds = foldCache?.folds ?? NO_FOLDS;
  const retryCacheRef = useRef<
    { readonly messages: readonly GramUIMessage[]; readonly value: ReadonlySet<string> } | undefined
  >(undefined);
  const retryHidden = useMemo(
    () =>
      orchestrated ? NO_RETRY_HIDDEN : incrementalRetryHidden(retryCacheRef.current, messages),
    [messages, orchestrated],
  );
  useLayoutSync(() => {
    foldCacheRef.current = foldCache;
    retryCacheRef.current = orchestrated ? undefined : { messages, value: retryHidden };
  }, [foldCache, orchestrated, messages, retryHidden]);
  const chosenFolds = useTurnFolds((s) => s.chosen);
  const runningTurn = runningTurnOf(foldCache);
  const [keptRows, setKeptRows] = useState(NOTHING_KEPT);
  const kept = keepRows(keptRows, {
    live: streamingIds,
    running: runningTurn,
    away: !isFollowing && !scrolledEnd,
  });
  if (kept !== keptRows) setKeptRows(kept);
  const unfolded = (turn: string) => turn === runningTurn || turn === kept.turn;
  const closedFold = (messageId: string) => {
    const fold = folds.get(messageId);
    return fold === undefined || isFoldOpen(chosenFolds, threadId, fold.turn, unfolded(fold.turn))
      ? undefined
      : fold;
  };
  const revealFold = useCallback(
    (messageId: string | undefined) => {
      const fold = messageId === undefined ? undefined : foldCacheRef.current?.folds.get(messageId);
      if (fold === undefined || fold.hidden.size === 0) return false;
      const store = useTurnFolds.getState();
      const running = fold.turn === runningTurnOf(foldCacheRef.current);
      if (isFoldOpen(store.chosen, threadId, fold.turn, running)) return false;
      store.choose(threadId, fold.turn, true);
      return true;
    },
    [threadId],
  );
  const latestTurn = [...turnEnds.values()].at(-1);
  const turnEndOf = (messageId: string) => {
    const turnId = turnEnds.get(messageId);
    return inProgress && turnId === latestTurn ? undefined : turnId;
  };

  const measuredWidths = useRef(new Map<VirtualItem["key"], number>());
  const widthChanged = useRef(false);
  const measureRow = useCallback(
    (
      element: HTMLDivElement,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<HTMLDivElement, HTMLDivElement>,
    ) => {
      widthChanged.current = false;
      if (entry) {
        const key = instance.options.getItemKey(instance.indexFromElement(element));
        const width = entry.borderBoxSize[0]?.inlineSize ?? element.offsetWidth;
        const previous = measuredWidths.current.get(key);
        widthChanged.current = previous !== undefined && Math.abs(previous - width) > 0.5;
        measuredWidths.current.set(key, width);
      }
      const height = measureElement(element, entry, instance);
      const key = instance.options.getItemKey(instance.indexFromElement(element));
      if (instance.itemSizeCache.get(key) !== height) layoutRevision.current++;
      return height;
    },
    [],
  );

  // oxlint-disable-next-line react/incompatible-library -- opted out of memoization above
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    measureElement: measureRow,
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const message = rows[index];
      if (message !== undefined && retryHidden.has(message.id)) return 0;
      if (message !== undefined && !drawsRow(message)) return 0;
      return message ? estimateRowHeight(message, closedFold(message.id)) : 96;
    },
    overscan: 6,
    anchorTo: "end",
    followOnAppend: false,
    scrollEndThreshold: following.current && held.current === undefined ? 1 : -1,
    getItemKey: (index) => (rows[index] === undefined ? index : rowKey(rows[index])),
    paddingStart: earlier ? EARLIER_ROW : 0,
    paddingEnd: endRoom,
    scrollPaddingEnd: endRoom,
  });

  const setFollowing = useCallback(
    (value: boolean) => {
      following.current = value;
      virtualizer.options.scrollEndThreshold = value && held.current === undefined ? 1 : -1;
      setIsFollowing(value);
      if (value) setReaderPaused(false);
    },
    [virtualizer],
  );

  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    const hold = held.current;
    if (hold !== undefined) {
      const card = instance.measurementsCache.find((each) => each.key === hold);
      if (card !== undefined && item.index < card.index) return true;
    }
    const offset = (instance.scrollOffset ?? 0) + instance.scrollAdjustments;
    return !instance.itemSizeCache.has(item.key)
      ? item.start < offset
      : item.end <= offset && (widthChanged.current || instance.scrollDirection !== "backward");
  };

  const pendingJump = useRef<JumpRequest>(undefined);
  const previousMessages = useRef(rows);
  useLayoutEffect(() => {
    const previous = previousMessages.current;
    if (
      previous.length !== rows.length ||
      previous.some((message, index) => rowKey(message) !== rowKey(rows[index]!))
    ) {
      manualGesture.current = undefined;
      layoutRevision.current++;
      const keys = new Set(rows.map(rowKey));
      for (const key of measuredWidths.current.keys()) {
        if (typeof key !== "string" || !keys.has(key)) measuredWidths.current.delete(key);
      }
      virtualizer.cancelScroll();
      const target = pendingJump.current?.messageId;
      const index = target === undefined ? -1 : rows.findIndex((message) => message.id === target);
      if (index >= 0) virtualizer.scrollToIndex(index, { align: "start" });
    }
    previousMessages.current = rows;
  }, [rows, virtualizer]);

  const wantEarlier = (scroller: HTMLElement) => {
    if (!earlier || loadingEarlier || earlierFailed || onLoadEarlier === undefined) return;
    const short = scroller.scrollHeight <= scroller.clientHeight;
    if (short || scroller.scrollTop < EARLIER_THRESHOLD) onLoadEarlier();
  };

  const count = rows.length;
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!earlier || loading || loadingEarlier || earlierFailed || !scroller || count === 0) return;
    if (scroller.scrollHeight <= scroller.clientHeight) onLoadEarlier?.();
  }, [earlier, loading, loadingEarlier, earlierFailed, count, onLoadEarlier]);

  const compactingSince = compaction?.startedAt;
  const lastRow = rows.at(-1);
  const lastMessageId = lastRow === undefined ? undefined : rowKey(lastRow);
  useEffect(() => {
    if (following.current && held.current === undefined && count > 0) {
      virtualizer.scrollToIndex(count - 1, { align: "end" });
    }
  }, [count, lastMessageId, compactingSince, compactingRow, tailLine, virtualizer]);

  const appliedJump = useRef<JumpRequest>(undefined);
  const jumpIndex =
    jump?.messageId === undefined
      ? jump?.index
      : messages.findIndex((message) => message.id === jump.messageId);
  const numericJumpIndex = jump?.messageId === undefined ? jumpIndex : undefined;
  const jumpAvailable = jumpIndex !== undefined && jumpIndex >= 0;
  useEffect(() => {
    if (!jump || !jumpAvailable || (jump.messageId !== undefined && appliedJump.current === jump))
      return;
    const targetIndex =
      jump.messageId === undefined
        ? numericJumpIndex
        : previousMessages.current.findIndex((message) => message.id === jump.messageId);
    if (targetIndex === undefined || targetIndex < 0) return;
    appliedJump.current = jump;
    manualGesture.current = undefined;
    setFollowing(false);
    revealFold(previousMessages.current[targetIndex]?.id);
    virtualizer.scrollToIndex(targetIndex, { align: "start" });
    let settleFrame = 0;
    if (jump.messageId !== undefined) {
      pendingJump.current = jump;
      const started = performance.now();
      let stableFrames = 0;
      let lastOffset: number | undefined;
      const settle = () => {
        if (pendingJump.current !== jump) return;
        const index = previousMessages.current.findIndex(
          (message) => message.id === jump.messageId,
        );
        const offset = index < 0 ? undefined : virtualizer.getOffsetForIndex(index, "start")?.[0];
        const scroller = scrollRef.current;
        const rendered = scroller?.querySelector<HTMLElement>(
          `[data-message-id=${JSON.stringify(jump.messageId)}]`,
        );
        const atTarget =
          offset !== undefined &&
          rendered !== null &&
          rendered !== undefined &&
          Math.abs((scroller?.scrollTop ?? 0) - offset) < 1.5;
        stableFrames = atTarget && offset === lastOffset ? stableFrames + 1 : 0;
        lastOffset = offset;
        if (stableFrames >= 4 || performance.now() - started > 5000) {
          pendingJump.current = undefined;
          return;
        }
        settleFrame = requestAnimationFrame(settle);
      };
      settleFrame = requestAnimationFrame(settle);
    }
    const finish = () => {
      cancelAnimationFrame(settleFrame);
      if (pendingJump.current === jump) pendingJump.current = undefined;
    };
    const { toolCallId, ancestors = [] } = jump;
    if (toolCallId === undefined) return finish;
    const chain = [...ancestors, toolCallId];
    let frames = 10 + 2 * chain.length;
    let frame = 0;
    const focusCard = () => {
      const scroller = scrollRef.current;
      if (scroller && revealCard(scroller, chain)) return;
      if (--frames > 0) frame = requestAnimationFrame(focusCard);
    };
    frame = requestAnimationFrame(focusCard);
    return () => {
      cancelAnimationFrame(frame);
      finish();
    };
  }, [jump, numericJumpIndex, jumpAvailable, virtualizer, setFollowing, revealFold]);

  useEffect(() => {
    if (!reveal) return;
    pendingJump.current = undefined;
    virtualizer.cancelScroll();
    manualGesture.current = undefined;
    setFollowing(false);
    if (!revealFold(previousMessages.current[reveal.index]?.id)) {
      virtualizer.scrollToIndex(reveal.index, { align: "center" });
      return;
    }
    pendingJump.current = reveal;
    let frames = REVEAL_SETTLE_FRAMES;
    let frame = 0;
    const settle = () => {
      if (pendingJump.current !== reveal) return;
      virtualizer.scrollToIndex(reveal.index, { align: "start" });
      if (--frames > 0) frame = requestAnimationFrame(settle);
      else pendingJump.current = undefined;
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [reveal, virtualizer, setFollowing, revealFold]);

  useEffect(() => {
    if (!restore) return;
    const { anchor } = restore;
    pendingJump.current = undefined;
    virtualizer.cancelScroll();
    manualGesture.current = undefined;
    const index =
      anchor.messageId === undefined
        ? -1
        : previousMessages.current.findIndex((m) => m.id === anchor.messageId);
    if (anchor.atEnd || index === -1) {
      if (!anchor.atEnd) return;
      setFollowing(true);
      virtualizer.scrollToEnd();
      return;
    }
    setFollowing(false);
    virtualizer.scrollToIndex(index, { align: "start" });
    let frames = REVEAL_SETTLE_FRAMES;
    let frame = 0;
    const settle = () => {
      const scroller = scrollRef.current;
      const row = scroller?.querySelector<HTMLElement>(
        `[data-message-id=${JSON.stringify(anchor.messageId)}]`,
      );
      if (scroller && row) {
        const off =
          row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.top;
        if (Math.abs(off) > 1) scroller.scrollTop += off;
      } else virtualizer.scrollToIndex(index, { align: "start" });
      if (--frames > 0) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [restore, virtualizer, setFollowing]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    return () => {
      if (following.current || scroller === null) return;
      const top = scroller.getBoundingClientRect().top;
      const row = [...scroller.querySelectorAll<HTMLElement>("[data-message-id]")].find(
        (each) => each.getBoundingClientRect().bottom > top,
      );
      const key = row?.dataset["messageId"];
      if (row !== undefined && key !== undefined)
        holdReadingPlace(threadId, { key, offset: top - row.getBoundingClientRect().top });
    };
  }, [threadId]);
  const [comingBack] = useState(() => heldReadingPlace(threadId));
  useEffect(() => {
    if (comingBack !== undefined) releaseReadingPlace(threadId);
  }, [comingBack, threadId]);
  const hasMessages = rows.length > 0;
  useLayoutEffect(() => {
    if (comingBack === undefined || !hasMessages) return;
    const rowOf = () =>
      previousMessages.current.findIndex((message) => message.id === comingBack.key);
    const index = rowOf();
    if (index < 0) return;
    const request: JumpRequest = { index, messageId: comingBack.key, nonce: -1 };
    pendingJump.current = request;
    manualGesture.current = undefined;
    setFollowing(false);
    virtualizer.scrollToIndex(index, { align: "start" });
    const started = performance.now();
    let stableFrames = 0;
    let frame = 0;
    const settle = () => {
      if (pendingJump.current !== request) return;
      const start = virtualizer.measurementsCache[rowOf()]?.start;
      const scroller = scrollRef.current;
      if (start === undefined || scroller === null) {
        pendingJump.current = undefined;
        return;
      }
      const target = start + comingBack.offset;
      if (Math.abs(scroller.scrollTop - target) >= 1.5) {
        virtualizer.scrollToOffset(target);
        stableFrames = 0;
      } else stableFrames++;
      if (stableFrames >= 4 || performance.now() - started > RETURN_SETTLE_MS) {
        pendingJump.current = undefined;
        return;
      }
      frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => {
      cancelAnimationFrame(frame);
      if (pendingJump.current === request) pendingJump.current = undefined;
    };
  }, [comingBack, hasMessages, virtualizer, setFollowing]);

  const inPane = () => {
    const pane = scrollRef.current?.closest<HTMLElement>("[data-pane-index]");
    if (!pane) return false;
    const active = document.activeElement;
    return active === null || active === document.body
      ? pane.dataset.focused === "true"
      : pane.contains(active);
  };
  const step = (delta: 1 | -1) => {
    const scroller = scrollRef.current;
    if (!scroller || rows.length === 0) return;
    const current = document.activeElement?.closest<HTMLElement>("[data-index]");
    const from =
      current && scroller.contains(current)
        ? Number(current.dataset.index) + delta
        : (virtualizer.getVirtualItems().find((item) => item.end > scroller.scrollTop)?.index ??
            0) + (delta === 1 ? 0 : -1);
    const index = Math.min(rows.length - 1, Math.max(0, from));
    pendingJump.current = undefined;
    virtualizer.cancelScroll();
    manualGesture.current = undefined;
    setFollowing(false);
    virtualizer.scrollToIndex(index, { align: "start" });
    let frames = 10;
    const focusRow = () => {
      const row = scroller.querySelector<HTMLElement>(`[data-index="${index}"]`);
      if (row) row.focus({ preventScroll: true });
      else if (--frames > 0) requestAnimationFrame(focusRow);
    };
    requestAnimationFrame(focusRow);
  };
  useShortcut({
    id: "thread.previousMessage",
    keys: "alt+arrowup",
    label: "Previous message",
    group: "Thread",
    focusScope: inPane,
    run: () => step(-1),
  });
  useShortcut({
    id: "thread.nextMessage",
    keys: "alt+arrowdown",
    label: "Next message",
    group: "Thread",
    focusScope: inPane,
    run: () => step(1),
  });

  const totalSize = virtualizer.getTotalSize();
  const catchUp = useCallback(() => {
    if (following.current && held.current === undefined && !scrolledToEnd(scrollRef.current))
      virtualizer.scrollToEnd();
  }, [virtualizer]);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller !== null) endWatch.laidOut(scroller);
    if (!isFollowing) setScrolledEnd(scrolledToEnd(scrollRef.current));
    else catchUp();
  }, [totalSize, isFollowing, catchUp, endWatch]);
  useSubscription(() => {
    const scroller = scrollRef.current;
    if (scroller === null || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(catchUp);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [catchUp]);

  const interruptJump = (reader = true) => {
    pendingJump.current = undefined;
    virtualizer.cancelScroll();
    manualGesture.current = undefined;
    lastScrollTop.current = scrollRef.current?.scrollTop ?? 0;
    setFollowing(false);
    if (reader) setReaderPaused(true);
  };

  const forwardGesture = (kind: ScrollGesture["kind"], scroller: HTMLDivElement) => {
    manualGesture.current = beginScrollGesture(
      kind,
      scroller,
      layoutRevision.current,
      performance.now(),
    );
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1) {
      manualGesture.current = undefined;
      setFollowing(true);
    }
  };

  const holdUnder = (target: EventTarget | null) => {
    const card = target instanceof Element ? target.closest(`[${HOLD_UNDER_POINTER}]`) : null;
    const row = card?.closest<HTMLElement>("[data-index]");
    const under = row ? rows[Number(row.dataset["index"])] : undefined;
    const key = under === undefined ? undefined : rowKey(under);
    if (key === held.current) return;
    const released = held.current !== undefined && key === undefined;
    held.current = key;
    virtualizer.options.scrollEndThreshold = following.current && key === undefined ? 1 : -1;
    if (released && following.current && rows.length > 0)
      virtualizer.scrollToIndex(rows.length - 1, { align: "end" });
  };

  const jumpToLatest = () => {
    pendingJump.current = undefined;
    virtualizer.cancelScroll();
    manualGesture.current = undefined;
    setFollowing(true);
    virtualizer.scrollToEnd();
  };

  const firstVisible = virtualizer
    .getVirtualItems()
    .find((item) => item.end > (virtualizer.scrollOffset ?? 0))?.index;
  const quietAtEnd = !isFollowing && !readerPaused && scrolledEnd;
  const currentId = virtualizer.isAtEnd(CURRENT_BOTTOM_TOLERANCE)
    ? chapters.at(-1)?.id
    : firstVisible === undefined
      ? undefined
      : chapters.findLast((chapter) => chapter.index <= firstVisible)?.id;

  const retryLoadEarlier = useCallback(() => onLoadEarlier?.(true), [onLoadEarlier]);
  const providersMounted = useTranscriptProvided();
  const rowsBody = (
    <div className="relative w-full thread-column" style={{ height: virtualizer.getTotalSize() }}>
      {earlier ? (
        <EarlierRow
          height={EARLIER_ROW}
          loading={loadingEarlier}
          failed={earlierFailed}
          onLoad={retryLoadEarlier}
        />
      ) : null}
      {virtualizer.getVirtualItems().map((item) => {
        const message = rows[item.index]!;
        const id = message.id;
        const closed = closedFold(id);
        const retried = retryHidden.has(id);
        const workOnly = !drawsRow(message);
        const hasTask = hasSubagentTool(message);
        const rowTurnEnd = turnEndOf(id);
        return (
          <div
            key={item.key}
            data-index={item.index}
            data-message-id={id}
            data-flash={flashId === id ? "true" : undefined}
            ref={virtualizer.measureElement}
            tabIndex={-1}
            className={cn(
              "absolute top-0 left-0 w-full rounded-(--radius-md) px-6 outline-none transition-[background-color,box-shadow] duration-(--dur-fast) [contain:content] [overflow-clip-margin:1rem] focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset data-[flash=true]:bg-highlight/10 data-[flash=true]:ring-2 data-[flash=true]:ring-highlight/50 data-[flash=true]:ring-inset",
              closed?.empty !== true && !retried && !workOnly && "py-1.5",
            )}
            style={{ transform: `translateY(${item.start}px)` }}
          >
            {cards &&
              item.index === 0 &&
              placements
                ?.get(-1)
                ?.map((job) => <cards.JobCard key={job.id} job={job} threadId={threadId} />)}
            {id === unreadFrom && <UnreadDivider />}
            {!retried && (
              <Row
                threadId={threadId}
                message={message}
                streamingIds={
                  hasTask || orchestrated || streamingIds.has(id) ? streamingIds : NOT_STREAMING
                }
                subagents={hasTask ? subagents : NO_SUBAGENTS}
                subagentUsage={hasTask ? subagentUsage : NO_SUBAGENT_USAGE}
                animate={animate}
                turnEnd={rowTurnEnd}
                turnUndo={rowTurnEnd === undefined ? undefined : turnUndos.get(rowTurnEnd)}
                fold={folds.get(id)}
                foldOpen={closed === undefined}
                closing={closings.get(id)}
                ungrouped={kept.replies.has(id)}
              />
            )}
            {cards &&
              placements
                ?.get(item.index)
                ?.map((job) => <cards.JobCard key={job.id} job={job} threadId={threadId} />)}
          </div>
        );
      })}
      {tailLine && (
        <div
          ref={measureCompacting}
          className="absolute left-0 flow-root w-full px-6"
          style={{ top: virtualizer.getTotalSize() - endRoom }}
        >
          {compactingLine !== undefined ? (
            <CompactingLine compaction={compactingLine} />
          ) : startLine !== undefined ? (
            <StartingProgress threadId={threadId} steps={startLine} />
          ) : stopLine !== undefined ? (
            <StopReceiptLine threadId={threadId} receipt={stopLine} />
          ) : workingSince !== undefined && !waitLine ? (
            <WorkingLine since={workingSince} />
          ) : silentLine ? (
            <SilentTurnLine
              soon={remindedToAnswer && !lastTurnOf(messages).some(isReplyReminder)}
              onDetails={showDetails}
            />
          ) : (
            waitLine && <WaitLine threadId={threadId} />
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="@container relative min-h-0 flex-1">
      {live && inProgress && messages.length > 0 ? (
        <FollowingLive
          following={isFollowing}
          streaming={streamingIds.size > 0}
          pressing={pressing}
          onJump={jumpToLatest}
        />
      ) : (
        !isFollowing &&
        !quietAtEnd &&
        rows.length > 0 && (
          <button
            type="button"
            className={cn(JUMP_PILL, pressing && "pointer-events-none")}
            onClick={jumpToLatest}
          >
            <JumpLabel>Jump to latest</JumpLabel>
          </button>
        )
      )}
      {onChapterJump && !simple && (
        <ConversationRail
          chapters={chapters}
          currentId={currentId}
          onJump={onChapterJump}
          scrollable={virtualizer.getTotalSize() > (virtualizer.scrollRect?.height ?? Infinity)}
          earlier={earlier}
          loadingEarlier={loadingEarlier}
          earlierFailed={earlierFailed}
          onLoadEarlier={retryLoadEarlier}
        />
      )}
      <div
        ref={scrollRef}
        data-testid="transcript"
        data-transcript=""
        className="h-full min-h-0 overflow-y-auto mask-b-from-[calc(100%-1.5rem)] [overflow-anchor:none] data-under:mask-t-from-[calc(100%-1rem)]"
        onWheel={(event) => {
          if (event.deltaY === 0) return;
          const el = event.currentTarget;
          interruptJump(canScroll(el));
          if (
            !event.defaultPrevented &&
            event.deltaY > 0 &&
            scrollOwner(event.target, el, event.deltaY) === el
          )
            forwardGesture("wheel", el);
        }}
        onTouchStart={(event) => {
          interruptJump(false);
          const touch = event.touches[0];
          touchPosition.current = touch ? { id: touch.identifier, y: touch.clientY } : undefined;
        }}
        onTouchMove={(event) => {
          const previous = touchPosition.current;
          const touch = Array.from(event.touches).find(
            (point) => point.identifier === previous?.id,
          );
          if (!previous || !touch) return;
          const delta = previous.y - touch.clientY;
          touchPosition.current = { id: touch.identifier, y: touch.clientY };
          if (delta === 0) return;
          interruptJump(canScroll(event.currentTarget));
          if (
            !event.defaultPrevented &&
            delta > 0 &&
            scrollOwner(event.target, event.currentTarget, delta) === event.currentTarget
          )
            forwardGesture("touch", event.currentTarget);
        }}
        onTouchEnd={() => {
          touchPosition.current = undefined;
        }}
        onTouchCancel={() => {
          touchPosition.current = undefined;
          manualGesture.current = undefined;
        }}
        onPointerOver={(event) => holdUnder(event.target)}
        onPointerLeave={() => holdUnder(null)}
        onPointerDown={(event) => {
          setPressing(true);
          const release = () => {
            setPressing(false);
            window.removeEventListener("pointerup", release, true);
            window.removeEventListener("pointercancel", release, true);
          };
          window.addEventListener("pointerup", release, true);
          window.addEventListener("pointercancel", release, true);
          scrollbarPointer.current = undefined;
          const el = event.currentTarget;
          const bounds = el.getBoundingClientRect();
          const scrollbar =
            event.target === el &&
            event.button === 0 &&
            event.clientX >= bounds.left + el.clientWidth;
          interruptJump(scrollbar);
          if (!scrollbar) holdStill(virtualizer, el);
          if (scrollbar) {
            scrollbarPointer.current = { id: event.pointerId, y: event.clientY };
            manualGesture.current = beginScrollGesture(
              "pointer",
              el,
              layoutRevision.current,
              performance.now(),
            );
          }
        }}
        onPointerMove={(event) => {
          const previous = scrollbarPointer.current;
          if (!previous || previous.id !== event.pointerId || (event.buttons & 1) === 0) return;
          scrollbarPointer.current = { id: event.pointerId, y: event.clientY };
          if (event.clientY > previous.y) forwardGesture("pointer", event.currentTarget);
        }}
        onPointerUp={() => {
          scrollbarPointer.current = undefined;
        }}
        onPointerCancel={() => {
          scrollbarPointer.current = undefined;
          if (manualGesture.current?.kind === "pointer") manualGesture.current = undefined;
        }}
        onKeyDown={(event) => {
          if (
            !["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)
          )
            return;
          const target = event.target instanceof Element ? event.target : null;
          const operatesControl =
            event.defaultPrevented ||
            target?.closest(
              "input, textarea, select, [contenteditable=true], [role=radio], [role=listbox], [role=menu]",
            ) != null ||
            (event.key === " " && target?.closest("button, a, [role=button]") != null);
          interruptJump(!operatesControl);
          if (operatesControl) {
            holdStill(virtualizer, event.currentTarget);
            return;
          }
          const forward =
            !["ArrowUp", "PageUp", "Home"].includes(event.key) &&
            !(event.key === " " && event.shiftKey);
          if (forward && scrollOwner(event.target, event.currentTarget, 0) === event.currentTarget)
            forwardGesture("key", event.currentTarget);
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          const bottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          const input = consumeScrollGesture(
            manualGesture.current,
            el,
            lastScrollTop.current,
            layoutRevision.current,
            performance.now(),
          );
          manualGesture.current = input.gesture;
          const pulledBack = endWatch.pulledBack(el, lastScrollTop.current);
          if (
            following.current &&
            !pulledBack &&
            el.scrollTop < lastScrollTop.current &&
            bottom > 1
          )
            setFollowing(false);
          else if (!following.current && input.resume) setFollowing(true);
          lastScrollTop.current = el.scrollTop;
          if (!following.current) setScrolledEnd(bottom <= 0);
          el.toggleAttribute("data-under", el.scrollTop > 0);
          if (!following.current) wantEarlier(el);
        }}
      >
        {loading ? (
          <p className="p-6 text-reading text-muted-foreground" data-testid="transcript-loading">
            {slow && loadingMessages
              ? "Loading conversation… The server is slow to answer; still trying."
              : "Loading conversation…"}
          </p>
        ) : rows.length === 0 ? (
          <>
            <EmptyThread threadId={threadId} />
            {cards && !!jobs?.length && (
              <div className="px-6">
                {jobs.map((job) => (
                  <cards.JobCard key={job.id} job={job} threadId={threadId} />
                ))}
              </div>
            )}
          </>
        ) : providersMounted ? (
          rowsBody
        ) : (
          <TranscriptProviders threadId={threadId}>{rowsBody}</TranscriptProviders>
        )}
      </div>
    </div>
  );
}

const scrolledToEnd = (el: HTMLElement | null) =>
  el === null || el.scrollHeight - el.scrollTop - el.clientHeight <= 0;

const canScroll = (el: HTMLElement) => el.scrollHeight - el.clientHeight > 1;

const NO_TURN_UNDOS: ReadonlyMap<TurnId, TurnUndoData> = new Map();
const NO_RETRY_HIDDEN: ReadonlySet<string> = new Set();
