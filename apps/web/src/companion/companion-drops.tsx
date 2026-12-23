import { createContext, useContext, useRef, useState } from "react";

import { useExternalSync, useSubscription } from "@/lib/effects";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useThreadFeed } from "@/stores/feeds";
import type { ThreadId } from "@gram/contracts";

import {
  activeTool,
  endingKey,
  endingsOf,
  excerpt,
  lastExchange,
  type CompanionTask,
  type Drop,
  type FollowedReply,
  type SeenReply,
} from "./companion-model";
import {
  awaySummary,
  EMPTY_QUEUE,
  enqueue,
  knownBefore,
  noteSeen,
  prune,
  release,
  seenKeys,
  type AwaySummary,
  type FirstSeen,
  type NudgeQueue,
  type QuietReason,
} from "./companion-nudges";
import { useCompanionSetupReady } from "./companion-setup-storage";
import { useCompanion, type CompanionSheet } from "./companion-store";

/** An orchestrator the companion follows in "All workspaces", for its replies. */
export interface FollowedThread {
  readonly threadId: ThreadId;
  readonly settled: boolean;
  readonly workspace: string;
  readonly workspaceId: string;
}

/** What a watched orchestrator last said, and whether its messages are in. */
export interface Heard {
  readonly reply: FollowedReply | undefined;
  readonly loaded: boolean;
}

/** The same report again, so a watcher reporting it changes nothing. */
export const sameHeard = (a: Heard | undefined, b: Heard): boolean =>
  a !== undefined &&
  a.loaded === b.loaded &&
  a.reply?.id === b.reply?.id &&
  a.reply?.threadId === b.reply?.threadId &&
  a.reply?.workspaceId === b.reply?.workspaceId &&
  a.reply?.workspace === b.reply?.workspace &&
  a.reply?.text === b.reply?.text &&
  a.reply?.settled === b.reply?.settled;

/** Follows one more orchestrator's thread and reports its latest reply. Draws nothing. */
export function ReplyWatch({
  thread,
  onReport,
}: {
  thread: FollowedThread;
  onReport: (heard: Heard) => void;
}) {
  const messages = useThreadFeed(thread.threadId, (s) => s.messages);
  const loaded = useThreadFeed(thread.threadId, (s) => s.phase === "live");
  const { reply, replyId } = lastExchange(messages);
  const busy = activeTool(messages) !== undefined;
  const settled = thread.settled && !busy;
  useSubscription(() => {
    onReport({
      loaded,
      reply:
        reply === undefined || replyId === undefined
          ? undefined
          : {
              id: replyId,
              threadId: thread.threadId,
              text: reply,
              settled,
              workspace: thread.workspace,
              workspaceId: thread.workspaceId,
            },
    });
    return undefined;
  }, [
    loaded,
    reply,
    replyId,
    settled,
    thread.threadId,
    thread.workspace,
    thread.workspaceId,
    onReport,
  ]);
  return null;
}

/** One unread completion (settled reply or finished task), keyed by workspace, thread and event. */
export interface UnreadResult {
  readonly key: string;
  readonly tone: "reply" | "done";
  readonly workspaceId?: string;
  readonly workspace?: string;
  readonly threadId: ThreadId;
  readonly eventId: string;
  readonly title: string;
  readonly text: string;
  readonly at: number;
}

/** One followed thread's live observation, used to track unread replies per workspace and thread. */
export interface ObservedThread {
  readonly threadId: ThreadId;
  readonly loaded: boolean;
  readonly workspaceId?: string;
  readonly workspace?: string;
  readonly reply?: {
    readonly id: string;
    readonly text: string;
    readonly settled: boolean;
  };
}

/** What the person is actively reading right now, so only that specific result clears. */
export interface ReadingSurface {
  readonly open: boolean;
  readonly sheet: CompanionSheet | undefined;
  readonly activeThreadId: ThreadId | undefined;
}

const KNOWN_KEEP = 400;
const UNREAD_KEEP = 50;

const appendBounded = (
  list: readonly string[],
  add: readonly string[],
  limit = KNOWN_KEEP,
): readonly string[] => {
  const fresh = add.filter((item) => !list.includes(item));
  return fresh.length === 0 ? list : [...list, ...fresh].slice(-limit);
};

const firstLineOf = (text: string): string => {
  const line = text.split("\n").find((each) => each.trim() !== "") ?? "Reply";
  return excerpt(line.replace(/[*_`#>]/gu, "").trim(), 60);
};

/** Canonical key for an unread reply: scoped by workspace, thread and message event. */
export const unreadReplyKey = (
  workspaceId: string | undefined,
  threadId: ThreadId,
  messageId: string,
): string => `reply:${workspaceId ?? ""}:${threadId}:${messageId}`;

/** Canonical key for an unread finished task: scoped by workspace, thread and completion event. */
export const unreadTaskKey = (
  workspaceId: string | undefined,
  threadId: ThreadId,
  at: number,
): string => `done:${workspaceId ?? ""}:${threadId}:${at}`;

/** Canonical key for an urgent alert (ask or failed task), used to deduplicate card and OS alert. */
export const urgentEventKey = (
  drop: Pick<Drop, "eventKey" | "tone" | "workspaceId" | "threadId" | "key">,
): string =>
  drop.eventKey ?? `${drop.tone}:${drop.workspaceId ?? ""}:${drop.threadId ?? ""}:${drop.key}`;

/** In-memory state of noticed and unread completions across workspaces and threads. */
export interface UnreadTracker {
  readonly loadedThreads: readonly ThreadId[];
  readonly tasksLoaded: boolean;
  readonly knownReplies: readonly string[];
  readonly knownTasks: readonly string[];
  readonly unread: readonly UnreadResult[];
}

export const EMPTY_UNREAD: UnreadTracker = {
  loadedThreads: [],
  tasksLoaded: false,
  knownReplies: [],
  knownTasks: [],
  unread: [],
};

const isReadingResult = (item: UnreadResult, reading: ReadingSurface): boolean => {
  if (!reading.open) return false;
  if (reading.sheet === undefined) {
    return item.tone === "reply" && reading.activeThreadId === item.threadId;
  }
  if (reading.sheet.kind === "reply") {
    return (
      item.tone === "reply" &&
      reading.sheet.threadId === item.threadId &&
      reading.sheet.messageId === item.eventId
    );
  }
  if (reading.sheet.kind === "task") {
    return item.tone === "done" && reading.sheet.threadId === item.threadId;
  }
  return false;
};

/**
 * Advances unread results for the observed threads and tasks: records each thread's and ledger's
 * initial history as already known without replaying it, adds newly settled replies and finished
 * tasks keyed by workspace, thread and event, and clears only the specific result being read.
 */
export function stepUnread(
  state: UnreadTracker,
  input: {
    readonly threads: readonly ObservedThread[];
    readonly tasks: readonly CompanionTask[] | undefined;
    readonly reading: ReadingSurface;
    readonly now: number;
  },
): UnreadTracker {
  let loadedThreads = state.loadedThreads;
  let knownReplies = state.knownReplies;
  let knownTasks = state.knownTasks;
  let tasksLoaded = state.tasksLoaded;
  let unread = state.unread;

  const newLoaded: ThreadId[] = [];
  const addReplyKeys: string[] = [];
  const addUnread: UnreadResult[] = [];

  for (const thread of input.threads) {
    if (!thread.loaded) continue;
    const wasLoaded = loadedThreads.includes(thread.threadId);
    if (!wasLoaded) {
      newLoaded.push(thread.threadId);
      if (thread.reply !== undefined && thread.reply.settled) {
        addReplyKeys.push(unreadReplyKey(thread.workspaceId, thread.threadId, thread.reply.id));
      }
      continue;
    }
    if (thread.reply === undefined || !thread.reply.settled) continue;
    const key = unreadReplyKey(thread.workspaceId, thread.threadId, thread.reply.id);
    if (knownReplies.includes(key) || addReplyKeys.includes(key)) continue;
    addReplyKeys.push(key);
    const candidate: UnreadResult = {
      key,
      tone: "reply",
      ...(thread.workspaceId === undefined ? {} : { workspaceId: thread.workspaceId }),
      ...(thread.workspace === undefined ? {} : { workspace: thread.workspace }),
      threadId: thread.threadId,
      eventId: thread.reply.id,
      title: firstLineOf(thread.reply.text),
      text: excerpt(thread.reply.text, 160),
      at: input.now,
    };
    if (!isReadingResult(candidate, input.reading)) addUnread.push(candidate);
  }

  const addTaskKeys: string[] = [];
  if (input.tasks !== undefined) {
    const doneTasks = input.tasks.filter((task) => task.phase === "done");
    if (!tasksLoaded) {
      tasksLoaded = true;
      for (const task of doneTasks) {
        addTaskKeys.push(unreadTaskKey(task.workspaceId, task.id, task.at));
      }
    } else {
      for (const task of doneTasks) {
        const key = unreadTaskKey(task.workspaceId, task.id, task.at);
        if (knownTasks.includes(key) || addTaskKeys.includes(key)) continue;
        addTaskKeys.push(key);
        const candidate: UnreadResult = {
          key,
          tone: "done",
          ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
          ...(task.workspace === undefined ? {} : { workspace: task.workspace }),
          threadId: task.id,
          eventId: `done:${task.at}`,
          title: task.title,
          text: excerpt(task.line ?? task.title, 140),
          at: task.at > 0 ? task.at : input.now,
        };
        if (!isReadingResult(candidate, input.reading)) addUnread.push(candidate);
      }
    }
  }

  if (newLoaded.length > 0) loadedThreads = [...loadedThreads, ...newLoaded];
  if (addReplyKeys.length > 0) knownReplies = appendBounded(knownReplies, addReplyKeys);
  if (addTaskKeys.length > 0) knownTasks = appendBounded(knownTasks, addTaskKeys);

  if (addUnread.length > 0) {
    const next = [...unread];
    for (const item of addUnread) {
      const existing = next.findIndex((each) => each.key === item.key);
      if (existing !== -1) next.splice(existing, 1);
      next.push(item);
    }
    unread = next.slice(-UNREAD_KEEP);
  }

  const remaining = unread.filter((item) => !isReadingResult(item, input.reading));
  if (remaining.length !== unread.length) unread = remaining;

  if (
    loadedThreads === state.loadedThreads &&
    tasksLoaded === state.tasksLoaded &&
    knownReplies === state.knownReplies &&
    knownTasks === state.knownTasks &&
    unread === state.unread
  ) {
    return state;
  }
  return { loadedThreads, tasksLoaded, knownReplies, knownTasks, unread };
}

/** Clears a single unread result by its key, leaving all other unread results intact. */
export function markUnreadRead(state: UnreadTracker, key: string): UnreadTracker {
  const unread = state.unread.filter((item) => item.key !== key);
  return unread.length === state.unread.length ? state : { ...state, unread };
}

/** Tracks which urgent events (asks and failed tasks) have already been noticed or alerted. */
export interface UrgentTracker {
  readonly loaded: boolean;
  readonly tasksLoaded: boolean;
  readonly alerted: readonly string[];
}

export const EMPTY_URGENT: UrgentTracker = {
  loaded: false,
  tasksLoaded: false,
  alerted: [],
};

const askDrop = (
  item: Pick<NeedsYouItem, "key" | "title" | "threadId" | "workspace" | "workspaceId">,
): Drop => ({
  key: item.key,
  tone: "needs",
  text: excerpt(item.title, 90),
  ...(item.threadId === undefined ? {} : { threadId: item.threadId }),
  ...(item.workspace === undefined ? {} : { workspace: item.workspace }),
  ...(item.workspaceId === undefined ? {} : { workspaceId: item.workspaceId }),
  eventKey: `needs:${item.workspaceId ?? ""}:${item.threadId ?? ""}:${item.key}`,
});

const failedDrop = (task: CompanionTask): Drop => ({
  key: `end:${endingKey(task)}`,
  tone: "failed",
  title: task.title,
  ...(task.blocked === true ? { word: "Blocked" } : {}),
  text: excerpt(task.line ?? task.title, 140),
  threadId: task.id,
  ...(task.workspace === undefined ? {} : { workspace: task.workspace }),
  ...(task.workspaceId === undefined ? {} : { workspaceId: task.workspaceId }),
  eventKey: `failed:${task.workspaceId ?? ""}:${task.id}:${task.at}`,
});

/**
 * Notices new urgent blockers (asks and failed tasks) once per canonical event key. Initial loaded
 * state is seeded as already known so startup, reload or reconnect never replays stale alerts.
 */
export function noticeUrgent(
  state: UrgentTracker,
  input: {
    readonly loaded: boolean;
    readonly tasksLoaded: boolean;
    readonly needs: readonly Pick<
      NeedsYouItem,
      "key" | "title" | "threadId" | "workspace" | "workspaceId"
    >[];
    readonly tasks: readonly CompanionTask[];
  },
): { readonly state: UrgentTracker; readonly fresh: readonly Drop[] } {
  const failed = endingsOf(input.tasks).filter((task) => task.phase === "failed");
  const addKeys: string[] = [];
  const fresh: Drop[] = [];

  if (input.loaded) {
    for (const item of input.needs) {
      const drop = askDrop(item);
      const key = urgentEventKey(drop);
      if (state.alerted.includes(key) || addKeys.includes(key)) continue;
      addKeys.push(key);
      if (state.loaded) fresh.push(drop);
    }
  }

  if (input.tasksLoaded) {
    for (const task of failed) {
      const drop = failedDrop(task);
      const key = urgentEventKey(drop);
      if (state.alerted.includes(key) || addKeys.includes(key)) continue;
      addKeys.push(key);
      if (state.tasksLoaded) fresh.push(drop);
    }
  }

  const loaded = state.loaded || input.loaded;
  const tasksLoaded = state.tasksLoaded || input.tasksLoaded;
  const alerted = addKeys.length > 0 ? appendBounded(state.alerted, addKeys) : state.alerted;
  if (loaded === state.loaded && tasksLoaded === state.tasksLoaded && alerted === state.alerted) {
    return { state, fresh };
  }
  return { state: { loaded, tasksLoaded, alerted }, fresh };
}

/** Shared context exposing unread results to Peek without extra prop drilling through Bubble. */
export interface UnreadContextValue {
  readonly quiet?: QuietReason | undefined;
  readonly items: readonly UnreadResult[];
  read(key: string): void;
}

const EMPTY_CONTEXT: UnreadContextValue = {
  items: [],
  read: () => {},
};

export const UnreadContext = createContext<UnreadContextValue>(EMPTY_CONTEXT);

export const useUnreadResults = (): UnreadContextValue => useContext(UnreadContext);

const SEEN_TICK_MS = 10_000;

/** What the companion says on its own: the urgent drop, what waits, what's new, and the away card. */
export interface Nudges {
  /** The urgent drop showing now: an ask or a failure, until answered or put away. */
  readonly shown: Drop | undefined;
  dismiss(): void;
  /** Urgent items held back while it is quiet. */
  readonly waiting: number;
  /** Unread finished work and replies keyed by workspace, thread and event, newest last. */
  readonly unseen: readonly UnreadResult[];
  /** Clears a single unread result by its key. */
  read(key: string): void;
  /** What changed while the person was away, until they look at it or put it away. */
  readonly away: AwaySummary | undefined;
  dismissAway(): void;
}

/**
 * What the companion says now. An ask or a failure drops out of the icon and stays until it is
 * answered or put away; while it is quiet (`quiet`) it waits, oldest first, and drops when the
 * quiet ends. Finished work and replies only count on the badge, appear in Peek, and clear only
 * when that specific result is read. When the person comes back from idle (`idleSince` cleared),
 * what came meanwhile is one card.
 */
export function useDrop({
  open,
  sheet,
  activeThreadId,
  loaded,
  reply,
  replies,
  observed,
  settled,
  needs,
  tasks,
  quiet = false,
  idleSince,
}: {
  open: boolean;
  sheet?: CompanionSheet | undefined;
  activeThreadId?: ThreadId | undefined;
  loaded: boolean;
  reply: SeenReply | undefined;
  replies: readonly FollowedReply[] | undefined;
  observed?: readonly ObservedThread[] | undefined;
  settled: boolean;
  needs: readonly NeedsYouItem[];
  tasks: readonly CompanionTask[] | undefined;
  quiet?: boolean;
  idleSince?: number | undefined;
}): Nudges {
  const tasksLoaded = tasks !== undefined;
  const followed: readonly FollowedReply[] =
    replies ?? (reply === undefined ? [] : [{ ...reply, settled }]);
  const threads: readonly ObservedThread[] =
    observed ??
    (activeThreadId === undefined
      ? []
      : [
          {
            threadId: activeThreadId,
            loaded,
            ...(reply === undefined ? {} : { reply: { id: reply.id, text: reply.text, settled } }),
          },
        ]);

  const sheetSig =
    sheet === undefined
      ? ""
      : sheet.kind === "reply"
        ? `reply:${sheet.threadId}:${sheet.messageId}`
        : sheet.kind === "task"
          ? `task:${sheet.threadId}`
          : sheet.kind;
  const signature = [
    open,
    sheetSig,
    activeThreadId ?? "",
    loaded,
    tasksLoaded,
    settled,
    ...threads.map(
      (each) =>
        `${each.workspaceId ?? ""}:${each.threadId}:${each.loaded}:${each.reply?.id ?? ""}:${each.reply?.settled ?? false}`,
    ),
    "|",
    ...needs.map((item) => `${item.workspaceId ?? ""}:${item.threadId ?? ""}:${item.key}`),
    "|",
    ...(tasks ?? []).map((task) => `${task.workspaceId ?? ""}:${task.id}:${task.phase}:${task.at}`),
  ].join("\n");

  const [seen, setSeen] = useState<{
    signature: string;
    urgent: UrgentTracker;
    first: FirstSeen;
  }>(() => ({
    signature: "",
    urgent: EMPTY_URGENT,
    first: {},
  }));
  const [unreadState, setUnreadState] = useState<UnreadTracker>(EMPTY_UNREAD);
  const [standing, setStanding] = useState<Drop | undefined>(undefined);
  const [queue, setQueue] = useState<NudgeQueue>(EMPTY_QUEUE);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [away, setAway] = useState<AwaySummary | undefined>(undefined);
  const [idle, setIdle] = useState<number | undefined>(idleSince);
  const putAway = useCompanion((s) => s.dismissed);
  const pings = useCompanion((s) => s.pings);
  const setupIn = useCompanionSetupReady((s) => s.ready);
  const now = useNow(loaded, undefined, SEEN_TICK_MS);

  const stands = (drop: Drop): boolean =>
    !dismissed.has(drop.key) &&
    (drop.tone === "needs"
      ? needs.some((item) => item.key === drop.key)
      : !putAway.includes(drop.key.replace(/^end:/u, "")));

  if (seen.signature !== signature) {
    const noticed = noticeUrgent(seen.urgent, {
      loaded,
      tasksLoaded,
      needs,
      tasks: tasks ?? [],
    });
    const first = noteSeen(
      seen.first,
      seenKeys({ needs, tasks: tasks ?? [], replies: followed }),
      now,
      seen.urgent.loaded && seen.urgent.tasksLoaded,
    );
    setSeen({ signature, urgent: noticed.state, first });

    const nextUnread = stepUnread(unreadState, {
      threads,
      tasks,
      reading: { open, sheet, activeThreadId },
      now,
    });
    if (nextUnread !== unreadState) setUnreadState(nextUnread);

    if (!open && noticed.fresh.length > 0) {
      let currentStanding = standing !== undefined && stands(standing) ? standing : undefined;
      let nextQueue = queue;
      for (const drop of noticed.fresh) {
        if (quiet || currentStanding !== undefined) {
          nextQueue = enqueue(nextQueue, drop);
        } else {
          currentStanding = drop;
        }
      }
      if (currentStanding !== standing) setStanding(currentStanding);
      if (nextQueue !== queue) setQueue(nextQueue);
    }
  }

  if (open && standing !== undefined) {
    setDismissed((before) => new Set(before).add(standing.key));
    setStanding(undefined);
  }

  if (idle !== idleSince) {
    setIdle(idleSince);
    if (idle !== undefined && idleSince === undefined) {
      const summary = awaySummary(
        knownBefore(seen.first, idle - SEEN_TICK_MS),
        { needs, tasks: tasks ?? [], replies: followed },
        idle,
        now,
      );
      if (summary !== undefined) setAway(summary);
    }
  }

  const pruned = prune(queue, stands);
  if (pruned !== queue) setQueue(pruned);
  const standingNow = standing !== undefined && stands(standing) ? standing : undefined;
  if (!quiet && !open && standingNow === undefined && pruned.waiting.length > 0) {
    const { next, queue: rest } = release(pruned);
    setQueue(rest);
    if (next !== undefined) setStanding(next);
  }

  const shown = open || quiet ? undefined : standingNow;

  const pingedRef = useRef<Set<string>>(new Set());
  const liveNotifiedRef = useRef<string | undefined>(undefined);
  const shownKey = shown === undefined ? undefined : urgentEventKey(shown);
  useExternalSync(() => {
    const bridge = typeof window === "undefined" ? undefined : window.gram;
    if (shown === undefined || shownKey === undefined) {
      if (liveNotifiedRef.current !== undefined) {
        bridge?.withdrawNotification?.(liveNotifiedRef.current);
        liveNotifiedRef.current = undefined;
      }
      return undefined;
    }
    const id = `companion:${shownKey}`;
    if (liveNotifiedRef.current !== undefined && liveNotifiedRef.current !== id) {
      bridge?.withdrawNotification?.(liveNotifiedRef.current);
      liveNotifiedRef.current = undefined;
    }
    if (!pings || !setupIn || bridge === undefined || !(bridge.companion?.isWindow ?? false))
      return undefined;
    if (pingedRef.current.has(shownKey)) return undefined;
    if (pingedRef.current.size >= KNOWN_KEEP) {
      const first = pingedRef.current.values().next().value;
      if (first !== undefined) pingedRef.current.delete(first);
    }
    pingedRef.current.add(shownKey);
    liveNotifiedRef.current = id;
    const word = shown.word ?? (shown.tone === "failed" ? "Failed" : "Needs you");
    bridge.notify({
      id,
      title: shown.title === undefined ? word : `${word}: ${shown.title}`,
      body: shown.text,
    });
    return undefined;
  }, [shown, shownKey, pings, setupIn]);

  useSubscription(
    () => () => {
      if (liveNotifiedRef.current !== undefined) {
        window.gram?.withdrawNotification?.(liveNotifiedRef.current);
        liveNotifiedRef.current = undefined;
      }
    },
    [],
  );

  return {
    shown,
    dismiss: () => {
      if (shown !== undefined) setDismissed((before) => new Set(before).add(shown.key));
    },
    waiting: pruned.waiting.length + (quiet && standingNow !== undefined ? 1 : 0),
    unseen: unreadState.unread,
    read: (key: string) => setUnreadState((before) => markUnreadRead(before, key)),
    away: open ? undefined : away,
    dismissAway: () => setAway(undefined),
  };
}

const HEADING: Record<
  Drop["tone"],
  { readonly words: string; readonly className: string } | undefined
> = {
  needs: { words: "Needs you", className: "text-status-needs" },
  done: { words: "Done", className: "text-muted-foreground" },
  failed: { words: "Failed", className: "text-destructive" },
  reply: undefined,
};

/** A drop's heading: what it is, the workspace it is in when named, and the task it ends. */
export function DropHeading({ drop }: { drop: Drop }) {
  const heading = HEADING[drop.tone];
  const words = heading === undefined ? undefined : (drop.word ?? heading.words);
  const line = [words, drop.workspace, drop.title].filter((part) => part !== undefined).join(" · ");
  if (line === "") return null;
  return (
    <span
      data-testid="companion-drop-heading"
      className={cn(
        "mb-0.5 block truncate text-meta font-semibold",
        heading?.className ?? "text-muted-foreground",
      )}
    >
      {line}
    </span>
  );
}
