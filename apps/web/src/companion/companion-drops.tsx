import { useState } from "react";

import { useSubscription } from "@/lib/effects";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useThreadFeed } from "@/stores/feeds";
import type { ThreadId } from "@gram/contracts";

import {
  activeTool,
  endingsOf,
  lastExchange,
  noticeDrops,
  type CompanionTask,
  type Drop,
  type DropSeen,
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
  urgencyOf,
  type AwaySummary,
  type FirstSeen,
  type NudgeQueue,
} from "./companion-nudges";
import { useCompanionSetupReady } from "./companion-setup-storage";
import { useCompanion } from "./companion-store";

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
              text: reply,
              settled,
              workspace: thread.workspace,
              workspaceId: thread.workspaceId,
            },
    });
    return undefined;
  }, [loaded, reply, replyId, settled, thread.workspace, thread.workspaceId, onReport]);
  return null;
}

const SEEN_TICK_MS = 10_000;

/** What the companion says on its own: the urgent drop, what waits, what's new, and the away card. */
export interface Nudges {
  /** The urgent drop showing now: an ask or a failure, until answered or put away. */
  readonly shown: Drop | undefined;
  dismiss(): void;
  /** Urgent items held back while it is quiet. */
  readonly waiting: number;
  /** Finished work and replies since the dropdown was last opened, newest last. */
  readonly unseen: readonly Drop[];
  /** What changed while the person was away, until they look at it or put it away. */
  readonly away: AwaySummary | undefined;
  dismissAway(): void;
}

/**
 * What the companion says now. An ask or a failure drops out of the icon and stays until it is
 * answered or put away; while it is quiet (`quiet`) it waits, oldest first, and drops when the
 * quiet ends. Finished work and replies only count on the badge and name themselves in the hint.
 * When the person comes back from idle (`idleSince` cleared), what came meanwhile is one card.
 */
export function useDrop({
  open,
  loaded,
  reply,
  replies,
  settled,
  needs,
  tasks,
  quiet = false,
  idleSince,
}: {
  open: boolean;
  loaded: boolean;
  reply: SeenReply | undefined;
  replies: readonly FollowedReply[] | undefined;
  settled: boolean;
  needs: readonly NeedsYouItem[];
  tasks: readonly CompanionTask[] | undefined;
  quiet?: boolean;
  idleSince?: number | undefined;
}): Nudges {
  const endings = endingsOf(tasks ?? []);
  const tasksLoaded = tasks !== undefined;
  const followed: readonly FollowedReply[] =
    replies ?? (reply === undefined ? [] : [{ ...reply, settled }]);
  const signature = [
    open,
    loaded,
    tasksLoaded,
    settled,
    reply?.id ?? "",
    ...(replies ?? []).map((each) => `${each.id}:${each.settled}`),
    ...needs.map((item) => item.key),
    "|",
    ...(tasks ?? []).map((task) => `${task.id}:${task.phase}`),
  ].join("\n");
  const [seen, setSeen] = useState<{ signature: string; drops: DropSeen; first: FirstSeen }>(
    () => ({
      signature: "",
      drops: {
        replies: [],
        keys: needs.map((item) => item.key),
        endings: [],
        loaded: false,
        tasksLoaded: false,
      },
      first: {},
    }),
  );
  const [standing, setStanding] = useState<Drop | undefined>(undefined);
  const [queue, setQueue] = useState<NudgeQueue>(EMPTY_QUEUE);
  const [unseen, setUnseen] = useState<readonly Drop[]>([]);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [away, setAway] = useState<AwaySummary | undefined>(undefined);
  const [idle, setIdle] = useState<number | undefined>(idleSince);
  const putAway = useCompanion((s) => s.dismissed);
  const now = useNow(loaded, undefined, SEEN_TICK_MS);

  const stands = (drop: Drop): boolean =>
    !dismissed.has(drop.key) &&
    (drop.tone === "needs"
      ? needs.some((item) => item.key === drop.key)
      : !putAway.includes(drop.key.replace(/^end:/u, "")));

  const speak = (drop: Drop) => {
    if (quiet) setQueue((before) => enqueue(before, drop));
    else {
      setStanding(drop);
      ping(drop);
    }
  };

  if (seen.signature !== signature) {
    const noticed = noticeDrops(seen.drops, {
      reply,
      settled,
      ...(replies === undefined ? {} : { replies }),
      needs,
      endings,
      tasksLoaded,
      loaded,
      open: false,
    });
    const first = noteSeen(
      seen.first,
      seenKeys({ needs, tasks: tasks ?? [], replies: followed }),
      now,
      seen.drops.loaded && seen.drops.tasksLoaded,
    );
    setSeen({ signature, drops: noticed.seen, first });
    for (const drop of [noticed.ask, noticed.ended, noticed.reply]) {
      if (drop === undefined) continue;
      if (urgencyOf(drop) === "urgent") {
        if (!open) speak(drop);
      } else if (!open)
        setUnseen((before) => [...before.filter((d) => d.key !== drop.key), drop].slice(-20));
    }
  }

  if (open && unseen.length > 0) setUnseen([]);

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
  if (!quiet && standingNow === undefined && pruned.waiting.length > 0) {
    const { next, queue: rest } = release(pruned);
    setQueue(rest);
    if (next !== undefined) {
      setStanding(next);
      ping(next);
    }
  }

  const shown = open || quiet ? undefined : standingNow;
  return {
    shown,
    dismiss: () => {
      if (shown !== undefined) setDismissed((before) => new Set(before).add(shown.key));
    },
    waiting: pruned.waiting.length + (quiet && standingNow !== undefined ? 1 : 0),
    unseen,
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

function ping(drop: Drop): void {
  if (!useCompanion.getState().pings || !useCompanionSetupReady.getState().ready) return;
  const bridge = typeof window === "undefined" ? undefined : window.gram;
  if (bridge === undefined || !(bridge.companion?.isWindow ?? false)) return;
  const word = drop.word ?? (drop.tone === "failed" ? "Failed" : "Needs you");
  bridge.notify({
    id: `companion:${drop.key}`,
    title: drop.title === undefined ? word : `${word}: ${drop.title}`,
    body: drop.text,
  });
}
