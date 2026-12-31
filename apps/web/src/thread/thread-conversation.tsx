import {
  closingWords,
  type BackgroundTask,
  type DeliveredDigest,
  type GramUIMessage,
  type Thread,
  type ThreadId,
  type ThreadStatus,
  type TurnId,
  type TurnUndoData,
} from "@gram/contracts";
import {
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { useReturns } from "@/desktop/presence";
import { useShortcut } from "@/keyboard/registry";
import { useExternalSync, useLayoutSync } from "@/lib/effects";
import { lazyPart } from "@/lib/lazy-part";
import { sleep } from "@/lib/sleep";
import { StatusHeader } from "@/orchestration/status-header";
import { OrchestratorStreamProvider, useOrchestratorStream } from "@/orchestration/stream-context";
import { incrementalTurnEndMessages } from "@/panels/turn-diff";
import { useTitlebarOutline } from "@/shell/titlebar-outline";
import { useActivity } from "@/stores/activity";
import { loadEarlier, useThreadFeed } from "@/stores/feeds";
import { outgoingMessage } from "@/stores/outgoing";
import { useRevealStore } from "@/stores/reveal";

import { AwaitingMachine, MachineStarting } from "./awaiting-machine";
import { sameCommand, toggleCommandView, useCommandViewStore } from "./command-view-store";
import type { FindBar } from "./find-bar";
import { LimitWaitLine } from "./limit-wait-line";
import { incrementalChapters, type Chapter } from "./parts";
import { activeStreamingIds } from "./streaming";
import { SubagentStrip } from "./subagent-strip";
import {
  nextJump,
  runningSubagents,
  stripRows,
  type RunningSubagent,
  type StripRow,
} from "./subagent-strip-model";
import { useHasHostCard } from "./tool-cards";
import { TableOfContents } from "./table-of-contents";
import type { TraceView } from "./trace-view";
import { useTraceViewStore } from "./trace-view-store";
import { Transcript, transcriptScroller, type JumpRequest, type ScrollRestore } from "./transcript";
import { showsRowInSimple } from "./simple-view";
import { TranscriptViewContext, useTranscriptView } from "./transcript-view";
import { incrementalTurnUndos } from "./turn-undo-marker";
import { useUnseenFrom } from "./unread";
import { useOutgoing } from "./use-outgoing";
import { useSplitSubagents } from "./use-split-subagents";
import { useStopTask } from "./use-stop-task";

const FLASH_MS = 1600;
const NO_STRIP_LINES: readonly StripRow[] = [];
const NO_CHAPTERS: readonly Chapter[] = [];
const NO_RUNNING: readonly RunningSubagent[] = [];
const NO_NESTED: ReadonlySet<string> = new Set();

const noop = () => {};

/** Feed-derived pane chrome mirrored from `ThreadConversation` only when it actually changes. */
export interface PaneFeedChrome {
  readonly chapters: readonly Chapter[];
  readonly earlier: boolean;
  readonly loadingEarlier: boolean;
  readonly earlierFailed: boolean;
  readonly digests: readonly DeliveredDigest[] | undefined;
  readonly running: readonly RunningSubagent[];
  readonly shownEmpty: boolean;
  readonly jumpToChapter: (messageId: string) => void;
  readonly jumpToSubagent: (run: RunningSubagent) => void;
  readonly loadEarlier: () => void;
}

/** Creates an isolated per-pane chrome store so header and strips skip streaming text deltas. */
export const createPaneFeedChrome = (): StoreApi<PaneFeedChrome> =>
  createStore<PaneFeedChrome>()(() => ({
    chapters: NO_CHAPTERS,
    earlier: false,
    loadingEarlier: false,
    earlierFailed: false,
    digests: undefined,
    running: NO_RUNNING,
    shownEmpty: true,
    jumpToChapter: noop,
    jumpToSubagent: noop,
    loadEarlier: noop,
  }));

const sameDigests = (
  a: readonly DeliveredDigest[] | undefined,
  b: readonly DeliveredDigest[] | undefined,
): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && a.length === b.length && a.every((d, i) => d === b[i]));

const sameRunning = (a: readonly RunningSubagent[], b: readonly RunningSubagent[]): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((run, i) => {
      const other = b[i]!;
      return (
        run.toolCallId === other.toolCallId &&
        run.index === other.index &&
        run.label === other.label &&
        run.subagentType === other.subagentType &&
        run.startedAt === other.startedAt &&
        run.note === other.note &&
        run.ancestors.length === other.ancestors.length &&
        run.ancestors.every((id, j) => id === other.ancestors[j])
      );
    }));

/** Subscribes to the live message feed and renders the transcript without re-rendering outer chrome. */
export function ThreadConversation({
  threadId,
  thread,
  status,
  phase,
  focused,
  awaiting,
  carriedByBar,
  restore,
  chromeStore,
}: {
  threadId: ThreadId;
  thread: Thread;
  status: ThreadStatus;
  phase: "loading" | "live" | "gone";
  focused: boolean;
  awaiting: boolean;
  carriedByBar: boolean;
  restore: ScrollRestore | undefined;
  chromeStore: StoreApi<PaneFeedChrome>;
}) {
  const slow = useThreadFeed(threadId, (s) => s.slow);
  const messages = useThreadFeed(threadId, (s) => s.messages);
  const streamingIds = useThreadFeed(threadId, (s) => s.streamingMessageIds);
  const earlier = useThreadFeed(threadId, (s) => s.earlier);
  const loadingEarlier = useThreadFeed(threadId, (s) => s.loadingEarlier);
  const earlierFailed = useThreadFeed(threadId, (s) => s.earlierFailed);
  const pageEarlier = useCallback(
    (retry?: boolean) =>
      loadEarlier(threadId, { retry: retry === true }).catch((error: unknown) =>
        console.error("thread history", error),
      ),
    [threadId],
  );
  const onLoadEarlier = useCallback((retry?: boolean) => void pageEarlier(retry), [pageEarlier]);
  const loadEarlierOutline = useCallback(() => void pageEarlier(true), [pageEarlier]);

  const { top, children, subagentUsage } = useSplitSubagents(messages);
  const { simple } = useTranscriptView();
  const chosen = use(TranscriptViewContext).chosen === true;
  const stream = useOrchestratorStream(thread, top, simple);
  const shown = stream?.plan.messages ?? top;
  const returns = useReturns();
  const unreadFrom = useUnseenFrom(
    threadId,
    shown,
    thread.lastViewedAt,
    phase !== "loading",
    returns,
  );

  const chaptersRef = useRef<
    { readonly messages: readonly GramUIMessage[]; readonly value: readonly Chapter[] } | undefined
  >(undefined);
  const chapters = useMemo(() => incrementalChapters(chaptersRef.current, shown), [shown]);
  const turnEndsRef = useRef<
    | { readonly messages: readonly GramUIMessage[]; readonly value: ReadonlyMap<string, TurnId> }
    | undefined
  >(undefined);
  const turnEnds = useMemo(() => incrementalTurnEndMessages(turnEndsRef.current, top), [top]);
  const undosRef = useRef<
    | {
        readonly messages: readonly GramUIMessage[];
        readonly value: ReadonlyMap<TurnId, TurnUndoData>;
      }
    | undefined
  >(undefined);
  const undos = useMemo(() => incrementalTurnUndos(undosRef.current, top), [top]);

  const nestedIds = useMemo(
    () =>
      children.size === 0
        ? NO_NESTED
        : new Set([...children.values()].flatMap((list) => list.map((m) => m.id))),
    [children],
  );
  const streamingSet = useMemo(
    () => activeStreamingIds(status, streamingIds, nestedIds),
    [status, streamingIds, nestedIds],
  );
  const runningRef = useRef<readonly RunningSubagent[]>(NO_RUNNING);
  const running = useMemo(() => {
    const next = runningSubagents({
      top,
      children,
      usage: subagentUsage,
      streamingIds: streamingSet,
    });
    return sameRunning(runningRef.current, next) ? runningRef.current : next;
  }, [top, children, subagentUsage, streamingSet]);

  const [chapterJump, setChapterJump] = useState<JumpRequest>();
  const shownRef = useRef(shown);
  const topRef = useRef(top);
  const lastSubagentJump = useRef<string>(undefined);

  const jumpToChapter = useCallback((messageId: string) => {
    const index = shownRef.current.findIndex((message) => message.id === messageId);
    if (index === -1) return;
    setChapterJump((previous) => ({
      index,
      messageId,
      nonce: (previous?.nonce ?? 0) + 1,
    }));
  }, []);

  const jumpToSubagent = useCallback((run: RunningSubagent) => {
    lastSubagentJump.current = run.toolCallId;
    const messageId = topRef.current[run.index]?.id;
    const index = shownRef.current.findIndex((m) => m.id === messageId);
    if (index === -1) return;
    setChapterJump({
      index,
      nonce: Date.now(),
      toolCallId: run.toolCallId,
      ancestors: run.ancestors,
    });
  }, []);

  const digests = stream?.plan.digests;
  const shownEmpty = shown.length === 0;
  useLayoutSync(() => {
    chaptersRef.current = { messages: shown, value: chapters };
    turnEndsRef.current = { messages: top, value: turnEnds };
    undosRef.current = { messages: top, value: undos };
    runningRef.current = running;
    shownRef.current = shown;
    topRef.current = top;
    const previous = chromeStore.getState();
    const nextDigests = sameDigests(previous.digests, digests) ? previous.digests : digests;
    const nextRunning = sameRunning(previous.running, running) ? previous.running : running;
    if (
      previous.chapters === chapters &&
      previous.earlier === earlier &&
      previous.loadingEarlier === loadingEarlier &&
      previous.earlierFailed === earlierFailed &&
      previous.digests === nextDigests &&
      previous.running === nextRunning &&
      previous.shownEmpty === shownEmpty &&
      previous.jumpToChapter === jumpToChapter &&
      previous.jumpToSubagent === jumpToSubagent &&
      previous.loadEarlier === loadEarlierOutline
    ) {
      return;
    }
    chromeStore.setState({
      chapters,
      earlier,
      loadingEarlier,
      earlierFailed,
      digests: nextDigests,
      running: nextRunning,
      shownEmpty,
      jumpToChapter,
      jumpToSubagent,
      loadEarlier: loadEarlierOutline,
    });
  }, [
    shown,
    top,
    chapters,
    turnEnds,
    undos,
    running,
    jumpToChapter,
    jumpToSubagent,
    loadEarlierOutline,
    chromeStore,
    earlier,
    loadingEarlier,
    earlierFailed,
    digests,
    shownEmpty,
  ]);

  useExternalSync(() => {
    if (!carriedByBar) return;
    const { set } = useTitlebarOutline.getState();
    set({
      threadId,
      chapters,
      earlier,
      loadingEarlier,
      earlierFailed,
      jump: (messageId) => chromeStore.getState().jumpToChapter(messageId),
      onLoadEarlier: () => chromeStore.getState().loadEarlier(),
    });
    return () => {
      if (useTitlebarOutline.getState().outline?.threadId === threadId) set(undefined);
    };
  }, [carriedByBar, threadId, chapters, earlier, loadingEarlier, earlierFailed, chromeStore]);

  const revealRequest = useRevealStore((s) => s.request);
  const revealIndex =
    revealRequest?.threadId === threadId
      ? shown.findIndex((m) => m.id === revealRequest.messageId)
      : -1;
  const revealLoaded =
    revealRequest?.threadId === threadId && top.some((m) => m.id === revealRequest.messageId);
  const revealNonce = revealIndex === -1 ? undefined : revealRequest?.nonce;
  const revealJump = useMemo(
    () => (revealNonce === undefined ? undefined : { index: revealIndex, nonce: revealNonce }),
    [revealIndex, revealNonce],
  );
  const flashId = revealNonce === undefined ? undefined : revealRequest?.messageId;
  const unloadedHit =
    revealRequest?.threadId === threadId && !revealLoaded && earlier
      ? revealRequest.messageId
      : undefined;
  useExternalSync(() => {
    if (unloadedHit === undefined || earlierFailed) return;
    loadEarlier(threadId, { until: unloadedHit }).catch((error: unknown) =>
      console.error("thread history", error),
    );
  }, [unloadedHit, threadId, earlierFailed]);

  useExternalSync(() => {
    if (revealNonce === undefined) return;
    let cancelled = false;
    void sleep(FLASH_MS).then(() => {
      if (!cancelled) useRevealStore.getState().done(revealNonce);
    });
    return () => {
      cancelled = true;
    };
  }, [revealNonce]);

  const hasCard = useHasHostCard();
  const hiddenHit = simple && revealIndex !== -1 ? shown[revealIndex] : undefined;
  useExternalSync(() => {
    if (hiddenHit === undefined || !chosen) return;
    const closing = closingWords(shown, status === "running").get(hiddenHit.id);
    if (!showsRowInSimple(hiddenHit, closing, hasCard)) {
      useActivity.getState().set("orchestrator", true);
    }
  }, [hiddenHit, chosen, shown, status, hasCard]);

  useShortcut(
    {
      id: "subagent.jump",
      keys: "mod+alt+j",
      label: "Jump to a running subagent (again for the next)",
      group: "Thread",
      when: () => running.length > 0,
      run: () => {
        const run = nextJump(running, lastSubagentJump.current);
        if (run) jumpToSubagent(run);
      },
    },
    focused,
  );

  const { conversation, queue: waiting } = useOutgoing(threadId);
  const outgoing = useMemo(() => conversation.map(outgoingMessage), [conversation]);

  const transcript = !(awaiting && shownEmpty) ? (
    <Transcript
      threadId={threadId}
      loading={phase === "loading"}
      slow={slow}
      messages={shown}
      subagents={children}
      subagentUsage={subagentUsage}
      runningSubagentRuns={running}
      streamingIds={streamingSet}
      turnEnds={turnEnds}
      turnUndos={undos}
      animate={focused}
      jump={chapterJump}
      chapters={chapters}
      onChapterJump={jumpToChapter}
      reveal={revealJump}
      restore={restore}
      flashId={flashId}
      earlier={earlier}
      loadingEarlier={loadingEarlier}
      earlierFailed={earlierFailed}
      onLoadEarlier={onLoadEarlier}
      live={thread.spawnedBy !== undefined}
      unreadFrom={unreadFrom}
      outgoing={outgoing}
    />
  ) : null;

  return (
    <>
      {awaiting && shownEmpty && (
        <div
          data-testid="machine-wait-scroll"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <AwaitingMachine thread={thread} sending={waiting[0]} />
        </div>
      )}
      {stream !== undefined ? (
        <OrchestratorStreamProvider stream={stream}>{transcript}</OrchestratorStreamProvider>
      ) : (
        transcript
      )}
      {awaiting && !shownEmpty && <AwaitingMachine thread={thread} sending={waiting[0]} />}
      {!awaiting && <MachineStarting thread={thread} />}
    </>
  );
}

/** Header Contents button subscribed only to outline fields in `chromeStore`. */
export function PaneTableOfContents({
  store,
  onJump,
  onLoadEarlier,
}: {
  store: StoreApi<PaneFeedChrome>;
  onJump: (messageId: string) => void;
  onLoadEarlier: () => void;
}) {
  const chapters = useStore(store, (s) => s.chapters);
  const earlier = useStore(store, (s) => s.earlier);
  const loadingEarlier = useStore(store, (s) => s.loadingEarlier);
  const earlierFailed = useStore(store, (s) => s.earlierFailed);
  return (
    <TableOfContents
      chapters={chapters}
      onJump={onJump}
      earlier={earlier}
      loadingEarlier={loadingEarlier}
      earlierFailed={earlierFailed}
      onLoadEarlier={onLoadEarlier}
    />
  );
}

/** Orchestrator status header subscribed only to digest changes in `chromeStore`. */
export function PaneStatusHeader({
  thread,
  store,
}: {
  thread: Thread;
  store: StoreApi<PaneFeedChrome>;
}) {
  const digests = useStore(store, (s) => s.digests);
  return <StatusHeader thread={thread} digests={digests} />;
}

/** Limit wait notice shown only while the transcript has no messages. */
export function PaneLimitWaitLine({
  thread,
  store,
}: {
  thread: Thread;
  store: StoreApi<PaneFeedChrome>;
}) {
  const shownEmpty = useStore(store, (s) => s.shownEmpty);
  return shownEmpty ? <LimitWaitLine thread={thread} /> : null;
}

/** Subagent and background task strip subscribed only to running subagent changes. */
export function PaneSubagentStrip({
  threadId,
  background,
  canStop,
  conversationOnly,
  store,
  onJump,
}: {
  threadId: ThreadId;
  background: readonly BackgroundTask[] | undefined;
  canStop: boolean;
  conversationOnly: boolean;
  store: StoreApi<PaneFeedChrome>;
  onJump: (run: RunningSubagent) => void;
}) {
  const running = useStore(store, (s) => s.running);
  const stripLines = useMemo(
    () => stripRows(running, background ?? [], canStop),
    [running, background, canStop],
  );
  const stopTask = useStopTask(threadId);
  const commandOf = (row: StripRow) =>
    row.output === undefined
      ? undefined
      : {
          threadId,
          ...row.output,
          command: row.command ?? row.label,
          startedAt: row.startedAt,
        };
  const shownCommand = useCommandViewStore((s) =>
    s.shown && s.open?.threadId === threadId ? s.open : undefined,
  );
  const shownRow =
    shownCommand === undefined
      ? undefined
      : stripLines.find((row) => {
          const open = commandOf(row);
          return open !== undefined && sameCommand(shownCommand, open);
        })?.key;
  const openCommand = (row: StripRow) => {
    const open = commandOf(row);
    if (open !== undefined) toggleCommandView(open);
  };
  return (
    <SubagentStrip
      rows={conversationOnly ? NO_STRIP_LINES : stripLines}
      shownRow={shownRow}
      onJump={onJump}
      onOpen={openCommand}
      onStop={stopTask}
    />
  );
}

/** Trace view wrapper that subscribes to messages only while the trace panel is open. */
export function ThreadTrace({
  TraceView: View,
  threadId,
  turn,
  working,
  waiting,
  onReveal,
}: {
  TraceView: ComponentType<Parameters<typeof TraceView>[0]>;
  threadId: ThreadId;
  turn: string | undefined;
  working: boolean;
  /** What the thread asks the person now, answered over its steps. */
  waiting?: ReactNode;
  onReveal: (messageId: string) => void;
}) {
  const messages = useThreadFeed(threadId, (s) => s.messages);
  const { top, children, subagentUsage } = useSplitSubagents(messages);
  return (
    <View
      threadId={threadId}
      messages={top}
      subagents={children}
      subagentUsage={subagentUsage}
      turn={turn}
      working={working}
      waiting={waiting}
      onTurn={(next) => useTraceViewStore.getState().show(threadId, next)}
      onClose={() => useTraceViewStore.getState().close(threadId)}
      onReveal={(messageId) => {
        useTraceViewStore.getState().close(threadId);
        onReveal(messageId);
      }}
    />
  );
}

const findBarBody = lazyPart(() => import("./find-bar"));

/** Find bar wrapper that subscribes to messages only while find-in-thread is open. */
export function ThreadFindBar({
  threadId,
  onReveal,
  onClose,
}: {
  threadId: ThreadId;
  onReveal: (messageId: string) => void;
  onClose: (anchor?: Parameters<Parameters<typeof FindBar>[0]["onClose"]>[0]) => void;
}) {
  const loaded = findBarBody.useModule(true);
  const messages = useThreadFeed(threadId, (s) => s.messages);
  const earlier = useThreadFeed(threadId, (s) => s.earlier);
  const { top } = useSplitSubagents(messages);
  if (loaded === undefined) return null;
  return (
    <loaded.FindBar
      threadId={threadId}
      messages={top}
      earlier={earlier}
      getScroller={() => transcriptScroller(threadId)}
      onReveal={onReveal}
      onClose={onClose}
    />
  );
}
