import { useState } from "react";

import { useSubscription } from "@/lib/effects";
import { useFlash } from "@/lib/timers";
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
import { useCompanion } from "./companion-store";

const DROP_MS = 9000;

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

/**
 * What drops out of the icon now: a new ask first, then a task that ended, then a settled reply,
 * from whichever followed orchestrator said it; each speaks once.
 */
export function useDrop({
  open,
  loaded,
  reply,
  replies,
  settled,
  needs,
  tasks,
}: {
  open: boolean;
  loaded: boolean;
  reply: SeenReply | undefined;
  replies: readonly FollowedReply[] | undefined;
  settled: boolean;
  needs: readonly NeedsYouItem[];
  tasks: readonly CompanionTask[] | undefined;
}) {
  const endings = endingsOf(tasks ?? []);
  const tasksLoaded = tasks !== undefined;
  const signature = [
    open,
    loaded,
    tasksLoaded,
    settled,
    reply?.id ?? "",
    ...(replies ?? []).map((each) => `${each.id}:${each.settled}`),
    ...needs.map((item) => item.key),
    "|",
    ...endings.map((task) => `${task.id}:${task.phase}`),
  ].join("\n");
  const [seen, setSeen] = useState<{ signature: string; drops: DropSeen }>(() => ({
    signature: "",
    drops: {
      replies: [],
      keys: needs.map((item) => item.key),
      endings: [],
      loaded: false,
      tasksLoaded: false,
    },
  }));
  const [ask, setAsk] = useState<Drop | undefined>(undefined);
  const [replied, flash] = useFlash<Drop>(DROP_MS);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  if (seen.signature !== signature) {
    const noticed = noticeDrops(seen.drops, {
      reply,
      settled,
      ...(replies === undefined ? {} : { replies }),
      needs,
      endings,
      tasksLoaded,
      loaded,
      open,
    });
    setSeen({ signature, drops: noticed.seen });
    if (noticed.ask !== undefined) setAsk(noticed.ask);
    const said = noticed.reply ?? noticed.ended;
    if (said !== undefined) flash(said);
    if (noticed.ended !== undefined) pingEnding(noticed.ended);
  }
  const askStands =
    ask !== undefined && !dismissed.has(ask.key) && needs.some((item) => item.key === ask.key);
  const shown = open
    ? undefined
    : askStands
      ? ask
      : replied !== undefined && !dismissed.has(replied.key)
        ? replied
        : undefined;
  return {
    shown,
    dismiss: () => {
      if (shown !== undefined) setDismissed((before) => new Set(before).add(shown.key));
    },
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

function pingEnding(drop: Drop): void {
  if (!useCompanion.getState().pings) return;
  const bridge = typeof window === "undefined" ? undefined : window.gram;
  if (bridge === undefined || !(bridge.companion?.isWindow ?? false)) return;
  bridge.notify({
    id: `companion:${drop.key}`,
    title: `${drop.word ?? (drop.tone === "failed" ? "Failed" : "Done")}: ${drop.title ?? "task"}`,
    body: drop.text,
  });
}
