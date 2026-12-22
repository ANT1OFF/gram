import type { ThreadId } from "@gram/contracts";
import { Clock } from "lucide-react";
import {
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from "react";

import { useAttachments } from "@/composer/use-attachments";
import { useExternalSync, useLatest, useSubscription } from "@/lib/effects";
import { useDelayed } from "@/lib/timers";
import { cn } from "@/lib/utils";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useThemeStore } from "@/theme/store";
import { useThreadFeed } from "@/stores/feeds";

import { useAvatarDrag } from "./companion-drag";
import { AwayCard } from "./companion-away";
import { CompanionFigure } from "./companion-figure";
import {
  Avatar,
  MicRing,
  unreadCountPhrase,
  useSpokenReplies,
  type AvatarCountSummary,
} from "./companion-pebble";
import {
  useDndWords,
  usePassThrough,
  useQuiet,
  useSurroundings,
  useTrayQuiet,
} from "./companion-quiet";
import {
  activeTool,
  companionState,
  lastExchange,
  tasksLine,
  openTasks,
  type ActiveTool,
  type AvatarMood,
  type AvatarSignals,
  type AvatarState,
  type CompanionTask,
  type FollowedReply,
  type SeenReply,
} from "./companion-model";
import type { QuietReason } from "./companion-nudges";
import { EDGE_GAP, ICON_SIZE, placementOf, type Dock, type Placement } from "./companion-position";
import { Customize } from "./companion-customize";
import { skinStyle } from "./companion-skin";
import { cornerStyle, findPlacement, placementAt, useWindowFit } from "./companion-window-fit";
import { openTask, useCompanion } from "./companion-store";
import { useCurrentSkin } from "./skin-store";
import { stepBack, useCompanionHost } from "./companion-host";
import type { HostedSource } from "./companion-hosted";
import {
  DropHeading,
  ReplyWatch,
  UnreadContext,
  sameHeard,
  useDrop,
  type FollowedThread,
  type Heard,
  type ObservedThread,
  type UnreadResult,
} from "./companion-drops";

const HINT_DWELL_MS = 600;

/**
 * The hover/focus pill beside the icon. During quiet mode or screen sharing it never leaks reply
 * excerpts, task titles, workspace names or live tool labels — only generic status and counts.
 */
export function avatarHint({
  fileOver,
  quiet,
  dndUntil,
  waiting,
  asking,
  stuck,
  unseen,
  toolLabel,
  state,
  tasksSummary,
}: {
  readonly fileOver: boolean;
  readonly quiet: QuietReason | undefined;
  readonly dndUntil: string | undefined;
  readonly waiting: number;
  readonly asking: number;
  readonly stuck: number;
  readonly unseen: readonly UnreadResult[];
  readonly toolLabel: string | undefined;
  readonly state: AvatarState;
  readonly tasksSummary: string | undefined;
}): string {
  if (fileOver) return "Drop to attach";
  const unreadReplies = unseen.filter((item) => item.tone === "reply").length;
  const unreadDone = unseen.length - unreadReplies;
  const unreadWords = unreadCountPhrase(unreadReplies, unreadDone);

  if (quiet !== undefined) {
    const base =
      quiet === "dnd"
        ? dndUntil === undefined
          ? "Do not disturb"
          : `Do not disturb ${dndUntil}`
        : quiet === "sharing"
          ? "Quiet while sharing"
          : quiet === "meeting"
            ? "Quiet during meeting"
            : "Quiet";
    const parts = [base];
    if (waiting > 0) parts.push(`${waiting} waiting`);
    else if (asking > 0) parts.push(asking === 1 ? "1 ask" : `${asking} asks`);
    if (stuck > 0) parts.push(`${stuck} failed`);
    if (unreadWords !== undefined) parts.push(unreadWords);
    return parts.join(" · ");
  }

  if (asking > 0 && unreadWords !== undefined) {
    return `${asking === 1 ? "1 ask" : `${asking} asks`} · ${unreadWords}`;
  }

  const latest = unseen.at(-1);
  if (latest !== undefined) {
    const prefix = `${latest.tone === "done" ? "Done" : "Replied"}${latest.workspace === undefined ? "" : ` · ${latest.workspace}`}`;
    const body = latest.tone === "done" ? latest.title : latest.text;
    const more = unseen.length > 1 ? ` · +${unseen.length - 1} more` : "";
    return `${prefix}: ${body}${more}`;
  }

  return (
    toolLabel ??
    (state === "error" ? "Something failed" : (tasksSummary ?? "Gram · nothing running"))
  );
}

/**
 * The companion's icon where the person put it, with what it shows on its own: a hint naming the
 * work under way while it is hovered, a glass drop when something urgent asks or fails while the
 * dropdown is closed, and the dropdown (`panel`) opened toward the side of the window with room.
 */
export function CompanionPresence({
  threadId,
  state,
  asks,
  busy,
  needs,
  tasks,
  settled,
  panel,
  beside,
  windowed = false,
  others,
  workspace,
  hosted,
}: {
  threadId: ThreadId | undefined;
  /** The companion a hosted server keeps, in place of a thread of Gram's. */
  hosted?: HostedSource | undefined;
  /** In "All workspaces": every orchestrator it follows, whose replies are tracked. */
  others?: readonly FollowedThread[] | undefined;
  /** In "All workspaces": the workspace `threadId` is in. */
  workspace?: { readonly name: string; readonly id: string } | undefined;
  /** What the threads say: failed, working or at rest. Asks and replies are laid over it. */
  state: AvatarMood;
  /** Something waits on the person: the waiting mark. */
  asks: boolean;
  /** A running worker's line, for the hint when the companion's own turn names no tool. */
  busy: ActiveTool | undefined;
  needs: readonly NeedsYouItem[];
  /** The work it follows, whose endings are tracked; `undefined` until it has loaded. */
  tasks: readonly CompanionTask[] | undefined;
  /** Its own thread's turn is over, so its latest reply is final. */
  settled: boolean;
  panel: ReactNode;
  /** What sits beside the open chat: the side panel. */
  beside?: ReactNode;
  /** In the desktop app's companion window: dragging moves the window, which fits its content. */
  windowed?: boolean;
}) {
  return threadId === undefined ? (
    <Presence
      state={state}
      asks={asks}
      needs={needs}
      tasks={tasks}
      tool={busy}
      hosted={hosted}
      reply={hosted?.reply}
      ownReply={hosted?.reply === undefined ? undefined : { ...hosted.reply, settled }}
      ownLoaded={hosted?.loaded}
      settled={hosted === undefined || settled}
      loaded={hosted?.loaded ?? true}
      panel={panel}
      beside={beside}
      windowed={windowed}
    />
  ) : (
    <ThreadPresence
      threadId={threadId}
      others={others}
      workspace={workspace}
      state={state}
      asks={asks}
      busy={busy}
      needs={needs}
      tasks={tasks}
      settled={settled}
      panel={panel}
      beside={beside}
      windowed={windowed}
    />
  );
}

function ThreadPresence({
  threadId,
  state,
  asks,
  busy,
  needs,
  tasks,
  settled,
  panel,
  beside,
  windowed,
  others,
  workspace,
}: {
  threadId: ThreadId;
  others: readonly FollowedThread[] | undefined;
  workspace: { readonly name: string; readonly id: string } | undefined;
  state: AvatarMood;
  asks: boolean;
  busy: ActiveTool | undefined;
  needs: readonly NeedsYouItem[];
  tasks: readonly CompanionTask[] | undefined;
  settled: boolean;
  panel: ReactNode;
  beside?: ReactNode;
  windowed: boolean;
}) {
  const messages = useThreadFeed(threadId, (s) => s.messages);
  const own = activeTool(messages);
  const tool = own ?? busy;
  const { reply, replyId } = lastExchange(messages);
  const loaded = useThreadFeed(threadId, (s) => s.phase === "live");
  const attachments = useAttachments({ threadId });
  const [heard, setHeard] = useState<Readonly<Record<string, Heard>>>({});
  const report = useLatest((id: string, next: Heard) =>
    setHeard((before) => (sameHeard(before[id], next) ? before : { ...before, [id]: next })),
  );
  const ownSettled = settled && own === undefined;
  const ownReply: FollowedReply | undefined =
    reply === undefined || replyId === undefined
      ? undefined
      : {
          id: replyId,
          threadId,
          text: reply,
          settled: ownSettled,
          ...(workspace === undefined
            ? {}
            : { workspace: workspace.name, workspaceId: workspace.id }),
        };
  const followed = others?.filter((each) => each.threadId !== threadId) ?? [];
  const replies =
    others === undefined
      ? undefined
      : [
          ...(ownReply === undefined ? [] : [ownReply]),
          ...followed.flatMap((each) => {
            const got = heard[each.threadId]?.reply;
            return got === undefined ? [] : [got];
          }),
        ];
  const observed: readonly ObservedThread[] = [
    {
      threadId,
      loaded,
      ...(workspace === undefined ? {} : { workspace: workspace.name, workspaceId: workspace.id }),
      ...(ownReply === undefined
        ? {}
        : { reply: { id: ownReply.id, text: ownReply.text, settled: ownReply.settled } }),
    },
    ...followed.map((each) => {
      const got = heard[each.threadId];
      return {
        threadId: each.threadId,
        loaded: got?.loaded === true,
        workspace: each.workspace,
        workspaceId: each.workspaceId,
        ...(got?.reply === undefined
          ? {}
          : {
              reply: {
                id: got.reply.id,
                text: got.reply.text,
                settled: got.reply.settled,
              },
            }),
      };
    }),
  ];
  const allLoaded = loaded && followed.every((each) => heard[each.threadId]?.loaded === true);
  return (
    <>
      {followed.map((each) => (
        <ReplyWatch
          key={each.threadId}
          thread={each}
          onReport={(next) => report.current(each.threadId, next)}
        />
      ))}
      <Presence
        threadId={threadId}
        onFiles={(files) => attachments.add(files)}
        state={tool !== undefined && state === "idle" ? "working" : state}
        asks={asks}
        needs={needs}
        tasks={tasks}
        tool={tool}
        reply={
          reply === undefined || replyId === undefined
            ? undefined
            : { id: replyId, threadId, text: reply }
        }
        ownReply={ownReply}
        ownLoaded={loaded}
        replies={replies}
        observed={observed}
        settled={ownSettled}
        loaded={others === undefined ? loaded : allLoaded}
        panel={panel}
        beside={beside}
        windowed={windowed}
      />
    </>
  );
}

const dockStyle = ({ edge, t }: Dock): CSSProperties => {
  const along = `calc(${EDGE_GAP}px + ${t} * (100% - ${2 * EDGE_GAP + ICON_SIZE}px))`;
  const far = `calc(100% - ${EDGE_GAP + ICON_SIZE}px)`;
  const alongEdge = Math.max(t, 1 - t);
  const horizontal = edge === "top" || edge === "bottom";
  const room = {
    "--companion-span": `calc(${ICON_SIZE}px + ${horizontal ? alongEdge : 1} * (100vw - ${2 * EDGE_GAP + ICON_SIZE}px))`,
    "--companion-height": `calc(${ICON_SIZE}px + ${horizontal ? 1 : alongEdge} * (100dvh - ${2 * EDGE_GAP + ICON_SIZE}px))`,
  };
  switch (edge) {
    case "top":
      return { ...room, left: along, top: EDGE_GAP };
    case "bottom":
      return { ...room, left: along, top: far };
    case "left":
      return { ...room, left: EDGE_GAP, top: along };
    case "right":
      return { ...room, left: far, top: along };
  }
};

const besideStyle = ({ vertical, horizontal }: Placement): string =>
  cn(
    "companion-beside absolute flex w-max max-w-[min(22rem,calc(100vw-2rem))] flex-col gap-2",
    vertical === "below" ? "top-full mt-2" : "bottom-full mb-2",
    horizontal === "end" ? "right-0 items-end" : "left-0 items-start",
  );

function Presence({
  threadId,
  hosted,
  state: mood,
  asks,
  needs,
  tasks,
  tool,
  reply,
  ownReply,
  ownLoaded = true,
  replies,
  observed,
  settled,
  loaded,
  panel,
  beside,
  windowed,
  onFiles,
}: {
  threadId?: ThreadId;
  hosted?: HostedSource | undefined;
  onFiles?: (files: FileList) => boolean;
  state: AvatarMood;
  asks: boolean;
  needs: readonly NeedsYouItem[];
  tasks: readonly CompanionTask[] | undefined;
  tool: ActiveTool | undefined;
  reply: SeenReply | undefined;
  ownReply?: FollowedReply | undefined;
  ownLoaded?: boolean | undefined;
  replies?: readonly FollowedReply[] | undefined;
  observed?: readonly ObservedThread[] | undefined;
  settled: boolean;
  loaded: boolean;
  panel: ReactNode;
  beside?: ReactNode;
  windowed: boolean;
}) {
  const open = useCompanion((s) => s.open);
  const sheet = useCompanion((s) => s.sheet);
  const customizing = useCompanion((s) => s.customizing);
  const setOpen = useCompanion((s) => s.setOpen);
  const dock = useCompanion((s) => s.dock);
  const around = useSurroundings(windowed);
  const quiet = useQuiet(around);
  const dndOnNow = quiet === "dnd";
  const dndUntil = useDndWords();
  useSpokenReplies(ownReply, { loaded: ownLoaded, quiet: quiet !== undefined });
  const drop = useDrop({
    open,
    sheet,
    activeThreadId: hosted?.threadId ?? threadId,
    loaded,
    reply,
    replies,
    observed,
    settled,
    needs,
    tasks,
    quiet: quiet !== undefined,
    idleSince: around?.idleSince,
  });
  useTrayQuiet(windowed, drop.waiting);
  const [hover, setHover] = useState<"pointer" | "keyboard">();
  const hovered = hover !== undefined;
  const [pressedSinceEnter, setPressedSinceEnter] = useState(false);
  const [fileOver, setFileOver] = useState(false);
  const onHover = (over: boolean, keyboard = false) => {
    setHover(over ? (keyboard ? "keyboard" : "pointer") : undefined);
    if (!over) setPressedSinceEnter(false);
  };
  const dismissed = useCompanion((s) => s.dismissed);
  const shownTasks = openTasks(tasks ?? [], dismissed);
  const stuck = shownTasks.filter((task) => task.phase === "failed").length;
  const asking = Math.max(needs.length, shownTasks.filter((task) => task.phase === "needs").length);
  const unreadReplies = drop.unseen.filter((item) => item.tone === "reply").length;
  const unreadDone = drop.unseen.length - unreadReplies;
  const counts: AvatarCountSummary = {
    asking,
    stuck,
    waiting: drop.waiting,
    unreadReplies,
    unreadDone,
  };
  const listening = useCompanion((s) => s.listening);
  const worn = useCurrentSkin();
  const solid = useThemeStore((s) => s.surfaces === "solid");
  const skin = hosted?.skin ?? worn;
  const state = companionState({
    mood,
    asks,
    replying: drop.shown?.tone === "reply",
  });
  const signals: AvatarSignals = {
    state,
    hover: hovered && !open,
    listening: open && listening,
    tool: tool?.kind ?? "none",
  };
  const anchor = useRef<HTMLDivElement>(null);
  const [nativeDragging, setNativeDragging] = useState(false);
  const [onScreen, setOnScreen] = useState<Placement>(() => placementAt("top-right"));
  const [placed, setPlaced] = useState(false);
  const [cornerKnown, setCornerKnown] = useState(!windowed);
  const place = (found: Placement) => {
    setOnScreen(found);
    setPlaced(true);
    setCornerKnown(true);
  };
  const placement = windowed ? onScreen : placementOf(dock);
  const canHint = hovered && !open && !customizing && !nativeDragging;
  const nativeHint = windowed && placement.horizontal === "end" && hover !== "keyboard";
  const dwelt = useDelayed(windowed && !nativeHint && canHint && !pressedSinceEnter, HINT_DWELL_MS);
  const hinting = windowed ? dwelt : canHint;
  const away = quiet === undefined && !hinting ? drop.away : undefined;
  const dropShown = hinting || away !== undefined ? undefined : drop.shown;
  const resting =
    !open && !customizing && dropShown === undefined && away === undefined && !hinting;
  const { dragging, handlers } = useAvatarDrag({
    anchor,
    windowed,
    placement,
    hinting,
    onPress: () => setPressedSinceEnter(true),
    onDrop: () => {
      if (resting) findPlacement(windowed, setOnScreen);
    },
    onTap: () => {
      drop.dismiss();
      setOpen(!open);
    },
    nativeDragging,
    setNativeDragging,
  });
  usePassThrough(windowed, around?.fullscreen === true);
  if (resting && placed) setPlaced(false);
  useExternalSync(() => {
    if (!resting || !cornerKnown) findPlacement(windowed, place);
  }, [resting, windowed, cornerKnown]);
  useWindowFit(
    windowed,
    anchor,
    placement,
    resting,
    open && !settled,
    resting ? cornerKnown : placed,
  );

  const host = useCompanionHost();
  useSubscription(() => {
    if (host === "overlay") return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      stepBack(host);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [host]);

  const hint = avatarHint({
    fileOver,
    quiet,
    dndUntil,
    waiting: drop.waiting,
    asking,
    stuck,
    unseen: drop.unseen,
    toolLabel: tool?.label,
    state,
    tasksSummary: tasksLine(shownTasks),
  });
  const decide = (key: string) => {
    if (hosted === undefined) useCompanion.getState().showSheet({ kind: "decide", start: key });
    else setOpen(true);
  };
  const readUnread = useLatest(drop.read);
  const unreadContext = useMemo(
    () => ({
      quiet,
      items: drop.unseen,
      read: (key: string) => readUnread.current(key),
    }),
    [quiet, drop.unseen, readUnread],
  );
  const files = {
    onDragEnter: (event: DragEvent<HTMLButtonElement>) => {
      if (onFiles === undefined || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      setFileOver(true);
    },
    onDragOver: (event: DragEvent<HTMLButtonElement>) => {
      if (onFiles === undefined || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: () => setFileOver(false),
    onDrop: (event: DragEvent<HTMLButtonElement>) => {
      if (onFiles === undefined || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      setFileOver(false);
      if (onFiles(event.dataTransfer.files)) {
        drop.dismiss();
        setOpen(true);
      }
    },
  };
  return (
    <div
      ref={anchor}
      data-testid="companion-anchor"
      data-edge={windowed ? undefined : dock.edge}
      data-windowed={windowed || undefined}
      data-dragging={dragging !== undefined || undefined}
      data-hidden={(windowed && around?.fullscreen === true) || undefined}
      data-quiet={quiet}
      data-solid={solid || undefined}
      className="companion-anchor absolute"
      style={{
        ...skinStyle(skin),
        ...(windowed
          ? cornerStyle(placement)
          : dragging === undefined
            ? dockStyle(dock)
            : { left: dragging.x, top: dragging.y }),
      }}
    >
      {windowed && <span aria-hidden className="companion-grip" />}
      <MicRing />
      {asking === 0 && stuck === 0 && (drop.waiting > 0 || drop.unseen.length > 0) && (
        <span
          aria-hidden
          data-testid="companion-count"
          data-tone={drop.waiting > 0 ? "needs" : "unseen"}
          className="companion-count pointer-events-none absolute -top-1 -right-1 z-10 grid h-4.5 min-w-4.5 place-items-center rounded-full px-1 font-mono text-meta leading-none font-semibold"
        >
          {Math.min(drop.waiting > 0 ? drop.waiting : drop.unseen.length, 9)}
          {(drop.waiting > 0 ? drop.waiting : drop.unseen.length) > 9 ? "+" : ""}
        </span>
      )}
      {dndOnNow && (
        <span
          aria-hidden
          data-testid="companion-dnd-mark"
          className="companion-dnd-mark pointer-events-none absolute -right-1 -bottom-1 z-10 grid size-4.5 place-items-center rounded-full"
        >
          <Clock className="size-2.5" />
        </span>
      )}
      {(asking > 0 || stuck > 0) && (
        <span
          aria-hidden
          data-testid="companion-count"
          data-tone={asking > 0 ? "needs" : "stuck"}
          className={cn(
            "companion-count pointer-events-none absolute -top-1 -right-1 z-10 grid h-4.5 min-w-4.5 place-items-center rounded-full px-1 font-mono text-meta leading-none font-semibold",
          )}
        >
          {Math.min(asking > 0 ? asking : stuck, 9)}
          {(asking > 0 ? asking : stuck) > 9 ? "+" : ""}
        </span>
      )}
      <Avatar
        state={state}
        asks={asks}
        figure={<CompanionFigure skin={skin} signals={signals} />}
        open={open}
        lifted={dragging !== undefined}
        nativeHint={nativeHint && resting && !pressedSinceEnter && !nativeDragging}
        label={tool?.label}
        counts={counts}
        quiet={quiet}
        onHover={onHover}
        {...handlers}
        fileOver={fileOver}
        files={files}
      />
      {hinting && dragging === undefined && (
        <span
          role="tooltip"
          data-testid="companion-hint"
          className={cn(
            "companion-glass companion-hint pointer-events-none absolute top-1/2 w-max max-w-[min(20rem,calc(100vw-5rem))] -translate-y-1/2 truncate rounded-full px-3 py-1 text-meta whitespace-nowrap",
            placement.horizontal === "end" ? "right-full mr-2" : "left-full ml-2",
          )}
        >
          {hint}
        </span>
      )}
      {dragging === undefined &&
        (open || customizing || dropShown !== undefined || away !== undefined) && (
          <div
            className={besideStyle(placement)}
            data-placement={`${placement.vertical}-${placement.horizontal}`}
          >
            {open ? (
              <UnreadContext value={unreadContext}>
                {panel}
                {beside}
              </UnreadContext>
            ) : customizing ? (
              <Customize windowed={windowed} threadId={threadId} waiting={drop.waiting} />
            ) : away !== undefined ? (
              <AwayCard
                away={away}
                onDismiss={drop.dismissAway}
                onAnswer={(key) => {
                  drop.dismissAway();
                  decide(key);
                }}
                onOpen={() => {
                  drop.dismissAway();
                  setOpen(true);
                }}
              />
            ) : (
              dropShown !== undefined && (
                <button
                  type="button"
                  key={dropShown.key}
                  data-testid="companion-drop"
                  data-tone={dropShown.tone}
                  onClick={() => {
                    drop.dismiss();
                    if (dropShown.tone === "needs") {
                      decide(dropShown.key);
                    } else if (dropShown.tone === "failed" && dropShown.threadId !== undefined) {
                      openTask({
                        id: dropShown.threadId,
                        title: dropShown.title ?? dropShown.text,
                        workspace: dropShown.workspace,
                      });
                    } else {
                      setOpen(true);
                    }
                  }}
                  className={cn(
                    "companion-glass companion-drop max-w-64 px-3 py-2 text-left text-body leading-snug text-foreground",
                    placement.vertical === "below" ? "origin-top" : "origin-bottom",
                  )}
                >
                  <DropHeading drop={dropShown} />
                  {dropShown.text}
                </button>
              )
            )}
          </div>
        )}
    </div>
  );
}
