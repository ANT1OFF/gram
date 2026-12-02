import { speakRepliesOn, type ThreadId } from "@gram/contracts";
import { Clock } from "lucide-react";
import {
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { useAttachments } from "@/composer/use-attachments";
import { useExternalSync, useLatest, useSubscription } from "@/lib/effects";
import { useDebounced } from "@/lib/timers";
import { onClock } from "@/motion/spin";
import { useServerSettings } from "@/settings-sync/store";
import { cn } from "@/lib/utils";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useThreadFeed } from "@/stores/feeds";

import { AwayCard } from "./companion-away";
import { CompanionFigure } from "./companion-figure";
import { useDndWords, useFade, useQuiet, useSurroundings, useTrayQuiet } from "./companion-quiet";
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
import {
  DRAG_THRESHOLD,
  EDGE_GAP,
  ICON_SIZE,
  placementOf,
  snapDock,
  type Dock,
  type Placement,
  type Point,
} from "./companion-position";
import { Customize } from "./companion-customize";
import { skinStyle } from "./companion-skin";
import { cornerStyle, findPlacement, placementAt, useWindowFit } from "./companion-window-fit";
import { useCompanion } from "./companion-store";
import { speak, spokenReply, useCompanionMic } from "./companion-voice";
import { useCurrentSkin } from "./skin-store";
import { desktopCompanion, leaveCompanion } from "./desktop-companion";
import {
  DropHeading,
  ReplyWatch,
  sameHeard,
  useDrop,
  type FollowedThread,
  type Heard,
} from "./companion-drops";

const STATE_WORDS: Record<AvatarState, string> = {
  idle: "Gram",
  working: "Gram is working",
  needs: "Gram is waiting for you",
  reply: "Gram replied",
  error: "Gram: something failed",
};

const HINT_DWELL_MS = 600;

/**
 * The companion's icon where the person put it, with what it shows on its own: a hint naming the
 * work under way while it is hovered, a glass drop when a reply lands or something new asks while
 * the dropdown is closed, and the dropdown (`panel`) opened toward the side of the window with room.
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
}: {
  threadId: ThreadId | undefined;
  /** In "All workspaces": every orchestrator it follows, whose replies drop out. */
  others?: readonly FollowedThread[] | undefined;
  /** In "All workspaces": the workspace `threadId` is in. */
  workspace?: { readonly name: string; readonly id: string } | undefined;
  /** What the threads say: failed, working or at rest. Asks and replies are laid over it. */
  state: AvatarMood;
  /** Something waits on the person: the amber mark. */
  asks: boolean;
  /** A running worker's line, for the hint when the companion's own turn names no tool. */
  busy: ActiveTool | undefined;
  needs: readonly NeedsYouItem[];
  /** The work it follows, whose endings drop out and ping; `undefined` until it has loaded. */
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
      reply={undefined}
      settled
      loaded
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
  const ownReply =
    reply === undefined || replyId === undefined
      ? undefined
      : {
          id: replyId,
          text: reply,
          settled: settled && own === undefined,
          ...(workspace === undefined
            ? {}
            : { workspace: workspace.name, workspaceId: workspace.id }),
        };
  useSpokenReplies(ownReply);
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
          reply === undefined || replyId === undefined ? undefined : { id: replyId, text: reply }
        }
        replies={replies}
        settled={settled && own === undefined}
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
  switch (edge) {
    case "top":
      return { left: along, top: EDGE_GAP };
    case "bottom":
      return { left: along, top: far };
    case "left":
      return { left: EDGE_GAP, top: along };
    case "right":
      return { left: far, top: along };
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
  state: mood,
  asks,
  needs,
  tasks,
  tool,
  reply,
  replies,
  settled,
  loaded,
  panel,
  beside,
  windowed,
  onFiles,
}: {
  threadId?: ThreadId;
  onFiles?: (files: FileList) => boolean;
  state: AvatarMood;
  asks: boolean;
  needs: readonly NeedsYouItem[];
  tasks: readonly CompanionTask[] | undefined;
  tool: ActiveTool | undefined;
  reply: SeenReply | undefined;
  replies?: readonly FollowedReply[] | undefined;
  settled: boolean;
  loaded: boolean;
  panel: ReactNode;
  beside?: ReactNode;
  windowed: boolean;
}) {
  const open = useCompanion((s) => s.open);
  const customizing = useCompanion((s) => s.customizing);
  const setOpen = useCompanion((s) => s.setOpen);
  const dock = useCompanion((s) => s.dock);
  const setDock = useCompanion((s) => s.setDock);
  const around = useSurroundings(windowed);
  const quiet = useQuiet(around);
  const dndOnNow = quiet === "dnd";
  const dndUntil = useDndWords();
  const drop = useDrop({
    open,
    loaded,
    reply,
    replies,
    settled,
    needs,
    tasks,
    quiet: quiet !== undefined,
    idleSince: around.idleSince,
  });
  useTrayQuiet(windowed, drop.waiting);
  const [hovered, setHovered] = useState(false);
  const [pressedSinceEnter, setPressedSinceEnter] = useState(false);
  const dwelt = useDebounced(hovered, hovered ? HINT_DWELL_MS : 0);
  const [fileOver, setFileOver] = useState(false);
  const onHover = (over: boolean) => {
    setHovered(over);
    if (!over) setPressedSinceEnter(false);
  };
  const dismissed = useCompanion((s) => s.dismissed);
  const shownTasks = openTasks(tasks ?? [], dismissed);
  const stuck = shownTasks.filter((task) => task.phase === "failed").length;
  const asking = Math.max(needs.length, shownTasks.filter((task) => task.phase === "needs").length);
  const listening = useCompanion((s) => s.listening);
  const skin = useCurrentSkin();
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
  const press = useRef<{ start: Point; offset: Point; moved: boolean } | undefined>(undefined);
  const [dragging, setDragging] = useState<Point | undefined>(undefined);
  const dragged = useRef(false);
  const [onScreen, setOnScreen] = useState<Placement>(() => placementAt("top-right"));
  const [placed, setPlaced] = useState(false);
  const [cornerKnown, setCornerKnown] = useState(!windowed);
  const place = (found: Placement) => {
    setOnScreen(found);
    setPlaced(true);
    setCornerKnown(true);
  };
  const placement = windowed ? onScreen : placementOf(dock);
  const moving = useRef(false);
  const hinting =
    (windowed ? hovered && dwelt && !pressedSinceEnter : hovered) && !open && !customizing;
  const away = quiet === undefined && !hinting ? drop.away : undefined;
  const dropShown = hinting || away !== undefined ? undefined : drop.shown;
  const resting =
    !open && !customizing && dropShown === undefined && away === undefined && !hinting;
  const faded = useFade(
    windowed,
    drop.shown !== undefined || drop.waiting > 0 || away !== undefined,
    open || customizing || dragging !== undefined,
    around.fullscreen,
  );
  if (resting && placed) setPlaced(false);
  const findPlace = () => findPlacement(windowed, setOnScreen);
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

  const area = () => anchor.current?.parentElement?.getBoundingClientRect();
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    setPressedSinceEnter(true);
    if (event.button !== 0) return;
    const box = anchor.current?.getBoundingClientRect();
    if (box === undefined) return;
    press.current = {
      start: { x: event.clientX, y: event.clientY },
      offset: { x: event.clientX - box.left, y: event.clientY - box.top },
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const held = press.current;
    const bounds = area();
    if (held === undefined || bounds === undefined) return;
    if ((event.buttons & 1) === 0) {
      endPress();
      return;
    }
    const dx = event.clientX - held.start.x;
    const dy = event.clientY - held.start.y;
    if (!held.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    const starting = !held.moved;
    held.moved = true;
    if (windowed) {
      const bridge = desktopCompanion();
      if (bridge?.dragStart !== undefined) {
        if (starting) bridge.dragStart({ x: held.start.x, y: held.start.y });
        return;
      }
      if (bridge === undefined || moving.current) return;
      moving.current = true;
      void bridge
        .moveBy({ dx, dy })
        .catch((error: unknown) => console.error("companion: move", error))
        .finally(() => {
          moving.current = false;
        });
      return;
    }
    setDragging({
      x: Math.min(
        Math.max(0, event.clientX - bounds.left - held.offset.x),
        bounds.width - ICON_SIZE,
      ),
      y: Math.min(
        Math.max(0, event.clientY - bounds.top - held.offset.y),
        bounds.height - ICON_SIZE,
      ),
    });
  };
  const tapped = useRef(false);
  const endPress = () => {
    const held = press.current;
    const bounds = area();
    press.current = undefined;
    if (held?.moved !== true) return;
    dragged.current = true;
    if (windowed) {
      desktopCompanion()?.dragEnd?.();
      findPlace();
      return;
    }
    if (dragging !== undefined && bounds !== undefined) setDock(snapDock(dragging, bounds));
    setDragging(undefined);
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    const held = press.current;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (held !== undefined && !held.moved && event.type === "pointerup") {
      press.current = undefined;
      tapped.current = true;
      drop.dismiss();
      setOpen(!open);
      return;
    }
    endPress();
  };
  useSubscription(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const companion = useCompanion.getState();
      if (companion.sheet !== undefined) companion.showSheet(undefined);
      else if (companion.open) {
        companion.setOpen(false);
        if (windowed) desktopCompanion()?.dismiss?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [windowed]);
  const ending = useLatest(endPress);
  useSubscription(() => {
    const end = () => ending.current();
    const hidden = () => {
      if (document.visibilityState === "hidden") end();
    };
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", end);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", end);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [ending]);
  const onClick = () => {
    if (tapped.current || dragged.current) {
      tapped.current = false;
      dragged.current = false;
      return;
    }
    drop.dismiss();
    setOpen(!open);
  };

  const latest = drop.unseen.at(-1);
  const hint = fileOver
    ? "Drop to attach"
    : dndOnNow
      ? `Do not disturb ${dndUntil ?? ""}${drop.waiting > 0 ? ` · ${drop.waiting} waiting` : ""}`
      : latest !== undefined
        ? `${latest.tone === "done" ? "Done" : "Replied"}${latest.workspace === undefined ? "" : ` · ${latest.workspace}`}: ${latest.title ?? latest.text}`
        : (tool?.label ??
          (state === "error"
            ? "Something failed"
            : (tasksLine(shownTasks) ?? "Gram · nothing running")));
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
      data-faded={faded || undefined}
      data-hidden={(windowed && around.fullscreen) || undefined}
      data-quiet={quiet}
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
        label={tool?.label}
        onClick={onClick}
        onHover={onHover}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onLostCapture={endPress}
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
              <>
                {panel}
                {beside}
              </>
            ) : customizing ? (
              <Customize windowed={windowed} threadId={threadId} waiting={drop.waiting} />
            ) : away !== undefined ? (
              <AwayCard
                away={away}
                onDismiss={drop.dismissAway}
                onAnswer={(key) => {
                  drop.dismissAway();
                  useCompanion.getState().showSheet({ kind: "decide", start: key });
                }}
                onOpen={() => {
                  drop.dismissAway();
                  setOpen(true);
                }}
              />
            ) : (
              drop.shown !== undefined && (
                <button
                  type="button"
                  key={drop.shown.key}
                  data-testid="companion-drop"
                  data-tone={drop.shown.tone}
                  onClick={() => {
                    const shown = drop.shown;
                    drop.dismiss();
                    if (shown?.workspaceId !== undefined)
                      useCompanion.getState().setSendTo(shown.workspaceId);
                    if (shown?.tone === "needs")
                      useCompanion.getState().showSheet({ kind: "decide", start: shown.key });
                    else setOpen(true);
                  }}
                  className={cn(
                    "companion-glass companion-drop max-w-64 px-3 py-2 text-left text-body leading-snug text-foreground",
                    placement.vertical === "below" ? "origin-top" : "origin-bottom",
                  )}
                >
                  <DropHeading drop={drop.shown} />
                  {drop.shown.text}
                </button>
              )
            )}
          </div>
        )}
    </div>
  );
}

function Avatar({
  state,
  asks,
  figure,
  open,
  lifted,
  label,
  onClick,
  onHover,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onLostCapture,
  fileOver,
  files,
}: {
  fileOver: boolean;
  files: {
    onDragEnter: (event: DragEvent<HTMLButtonElement>) => void;
    onDragOver: (event: DragEvent<HTMLButtonElement>) => void;
    onDragLeave: () => void;
    onDrop: (event: DragEvent<HTMLButtonElement>) => void;
  };
  state: AvatarState;
  asks: boolean;
  figure: ReactNode;
  open: boolean;
  lifted: boolean;
  label: string | undefined;
  onClick: () => void;
  onHover: (hovered: boolean) => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void;
  onLostCapture: () => void;
}) {
  const customizing = useCompanion((s) => s.customizing);
  const customize = useCompanion((s) => s.setCustomizing);
  return (
    <button
      type="button"
      data-testid="companion-avatar"
      data-state={state}
      data-asks={asks || undefined}
      data-lifted={lifted || undefined}
      data-file-over={fileOver || undefined}
      aria-expanded={open}
      aria-label={`${label ?? STATE_WORDS[state]}${asks ? ", something needs you" : ""}. ${open ? "Close" : "Open"} the companion`}
      onClick={onClick}
      onDoubleClick={() => leaveCompanion()}
      onContextMenu={(event) => {
        event.preventDefault();
        customize(!customizing);
      }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      onFocus={() => onHover(true)}
      onBlur={() => onHover(false)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={onLostCapture}
      {...files}
      className="companion-pebble relative grid shrink-0 cursor-grab touch-none place-items-center outline-none select-none focus-visible:focus-ring"
    >
      {figure}
    </button>
  );
}

const micLevels = new WeakMap<Element, () => number>();

const followMic = onClock({
  step: (element) => {
    const level = Math.min(1, Math.max(0, micLevels.get(element)?.() ?? 0));
    element.style.setProperty("--mic-level", level.toFixed(2));
  },
  rest: (element) => element.style.removeProperty("--mic-level"),
});

function MicRing() {
  const phase = useCompanionMic((s) => s.phase);
  const level = useCompanionMic((s) => s.level);
  if (phase === "off") return null;
  return (
    <span
      ref={(element) => {
        if (element === null || phase !== "listening") return;
        micLevels.set(element, level);
        const detach = followMic(element);
        return () => {
          detach?.();
          micLevels.delete(element);
        };
      }}
      aria-hidden
      data-testid="companion-mic"
      data-phase={phase}
      className="companion-mic"
    />
  );
}

function useSpokenReplies(
  reply: { readonly id: string; readonly text: string; readonly settled: boolean } | undefined,
) {
  const on = useServerSettings((s) => s.settings !== undefined && speakRepliesOn(s.settings));
  const said = useRef<string | undefined>(undefined);
  const seen = useRef(false);
  const replyId = reply?.id;
  const settled = reply?.settled === true;
  const words = useLatest(reply?.text);
  useExternalSync(() => {
    if (replyId === undefined || !settled) return;
    if (!seen.current) {
      seen.current = true;
      said.current = replyId;
      return;
    }
    if (said.current === replyId) return;
    said.current = replyId;
    if (!on || words.current === undefined) return;
    const short = spokenReply(words.current);
    if (short !== undefined) speak(short);
  }, [replyId, settled, on, words]);
}
