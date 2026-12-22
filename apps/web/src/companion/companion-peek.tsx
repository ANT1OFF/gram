import type { PlanItem, ThreadId, ThreadSummary } from "@gram/contracts";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { useExternalSync, useSubscription } from "@/lib/effects";
import { useDebounced } from "@/lib/timers";
import { cn } from "@/lib/utils";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { StatusDot } from "@/orchestration/status-dot";
import { useThreadFeed } from "@/stores/feeds";
import { useThreadsStore } from "@/stores/threads";

import { openTask, useCompanion } from "./companion-store";
import { X } from "lucide-react";

import { useUnreadResults, type UnreadResult } from "./companion-drops";
import { CompanionGlyph } from "./companion-glyphs";
import { quietLabel } from "./companion-nudges";
import { unreadCountPhrase } from "./companion-pebble";

import {
  activeTool,
  activityKeys,
  endingKey,
  hostLabel,
  topLineOf,
  type ActiveTool,
  type CompanionPlan,
  type CompanionTask,
} from "./companion-model";

const PEEK_OPEN_MS = 220;
const PEEK_CLOSE_MS = 160;
const PEEK_FOOT = 10;
const PEEK_HEADING_AND_ROW = 72;

const placePeek = (peek: HTMLDivElement | null) => {
  const row = peek?.previousElementSibling;
  if (peek === null || !(row instanceof HTMLElement)) return undefined;
  const bubble = peek.closest<HTMLElement>("[data-testid=companion-bubble]");
  const footer = bubble?.querySelector<HTMLElement>(":scope > form");
  const more = footer?.querySelector<HTMLElement>(".companion-more");

  const fit = () => {
    peek.hidden = row.offsetHeight === 0;
    if (peek.hidden) {
      if (bubble !== null) bubble.style.minHeight = "";
      return;
    }
    const top = row.offsetTop + row.offsetHeight;
    peek.style.top = `${top}px`;
    if (footer) {
      const aboveFooter = footer.offsetTop - top - 4;
      const aboveButtons =
        aboveFooter +
        (more === undefined || more === null
          ? 0
          : more.getBoundingClientRect().top - footer.getBoundingClientRect().top);
      const room = Math.min(aboveButtons, Math.max(aboveFooter, PEEK_HEADING_AND_ROW));
      peek.style.maxHeight = `${Math.max(0, room)}px`;
    } else {
      peek.style.maxHeight = `calc(100% - ${top + PEEK_FOOT}px)`;
    }
    if (
      bubble &&
      !bubble.style.height &&
      bubble.clientHeight < top + PEEK_HEADING_AND_ROW + (footer?.offsetHeight ?? PEEK_FOOT)
    )
      bubble.style.minHeight = `${Math.ceil(top + PEEK_HEADING_AND_ROW + (footer?.offsetHeight ?? PEEK_FOOT) + 12)}px`;
  };
  const observer = new ResizeObserver(fit);
  observer.observe(row);
  if (footer) observer.observe(footer);
  if (peek.offsetParent !== null) observer.observe(peek.offsetParent);
  for (const child of peek.children) observer.observe(child);
  fit();
  return () => {
    observer.disconnect();
    if (bubble !== null) bubble.style.minHeight = "";
  };
};

const TOP_TONE = {
  needs: "text-status-needs",
  working: "text-status-working",
  stuck: "text-destructive",
  quiet: "text-muted-foreground",
} as const;

export function Peek(props: Omit<PeekProps, "own" | "todos"> & { threadId: ThreadId | undefined }) {
  const { threadId, ...rest } = props;
  return threadId === undefined ? (
    <PeekView {...rest} own={undefined} todos={undefined} />
  ) : (
    <ThreadPeek threadId={threadId} {...rest} />
  );
}

function ThreadPeek({
  threadId,
  ...rest
}: Omit<PeekProps, "own" | "todos"> & { threadId: ThreadId }) {
  const messages = useThreadFeed(threadId, (s) => s.messages);
  const todos = useThreadsStore((s) => s.plans[threadId]);
  return <PeekView {...rest} own={activeTool(messages)} todos={todos} />;
}

/** An open Activity tab owns its unread mark. Otherwise offer one way to reach it. */
export interface ActivityControl {
  readonly keys: readonly string[];
  readonly fresh: boolean;
  readonly inPanel: boolean;
  readonly folded: boolean;
}

export function useActivityControl({
  tasks,
  plan,
  folded,
  inPanel,
  selected,
}: {
  tasks: readonly CompanionTask[];
  plan: CompanionPlan | undefined;
  /** The panel is folded and comes back on Activity. */
  folded: boolean;
  /** The panel is up with an Activity tab. */
  inPanel: boolean;
  selected: boolean;
}): ActivityControl {
  const keys = activityKeys(tasks, plan);
  const seen = useCompanion((s) => s.seen);
  const watching = useCompanion((s) => selected && s.open && s.sheet === undefined);
  const unseen = keys.filter((key) => !seen.includes(key));
  const freshKey = unseen.join("\n");
  useExternalSync(() => {
    if (watching && freshKey !== "") useCompanion.getState().see(freshKey.split("\n"));
  }, [watching, freshKey]);
  const fresh = unseen.length > 0 && !watching;
  return { keys, fresh, inPanel, folded };
}

const showActivity = (keys: readonly string[]) => {
  useCompanion.getState().see(keys);
  useCompanion.getState().showSide("activity", { activity: true });
};

interface PeekProps {
  stack: ReactNode;
  topic: string;
  activity: ActivityControl | undefined;
  needs: readonly NeedsYouItem[];
  hosts: readonly ThreadSummary[];
  tasks: readonly CompanionTask[];
  plan: CompanionPlan | undefined;
  todos: readonly PlanItem[] | undefined;
  busy: ActiveTool | undefined;
  own: ActiveTool | undefined;
  icons: ReactNode;
  working: boolean;
}

function PeekView({
  stack,
  topic,
  activity,
  needs,
  hosts,
  tasks,
  plan,
  todos,
  busy,
  own,
  icons,
  working,
}: PeekProps) {
  const unread = useUnreadResults();
  const unreadReplies = unread.items.filter((item) => item.tone === "reply").length;
  const unreadDone = unread.items.length - unreadReplies;
  const unreadLabel = unreadCountPhrase(unreadReplies, unreadDone);
  const step = own ?? busy;
  const running = working && step?.waiting !== true;
  const line = topLineOf({
    needs: [],
    step,
    plan,
    tasks: needs.length > 0 ? tasks.filter((task) => task.phase !== "needs") : tasks,
  });
  const offerActivity =
    activity !== undefined &&
    !activity.inPanel &&
    (activity.folded || activity.fresh || working || tasks.length > 0 || plan !== undefined);
  const quiet = unread.quiet;
  const status =
    quiet !== undefined
      ? { tone: "quiet" as const, text: quietLabel[quiet] }
      : needs.some((item) => item.kind === "approval") ||
          (stack && needs.some((item) => item.kind !== "failure"))
        ? { tone: "needs" as const, text: "Needs you" }
        : stack && needs.some((item) => item.kind === "failure")
          ? { tone: "stuck" as const, text: "Failed" }
          : line;
  const displayLine = status ?? { tone: "quiet" as const, text: unreadLabel ?? "Nothing running" };
  const toplineRef = useRef<HTMLButtonElement>(null);
  const peekRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  const [inside, setInside] = useState(false);
  const [eager, setEager] = useState(false);
  const settled = useDebounced(inside, inside ? PEEK_OPEN_MS : PEEK_CLOSE_MS);
  const open = settled || (eager && inside);
  const enter = () => setInside(true);
  const leave = () => {
    setInside(false);
    setEager(false);
  };
  const closePeek = () => {
    setPinned(false);
    setInside(false);
    setEager(false);
  };
  const shown = open || pinned;
  useSubscription(() => {
    if (!shown) return undefined;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !toplineRef.current?.contains(event.target) &&
        !peekRef.current?.contains(event.target)
      )
        closePeek();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [shown]);
  const hasMore =
    Boolean(stack) ||
    offerActivity ||
    unread.items.length > 0 ||
    hosts.length > 0 ||
    tasks.length > 0 ||
    plan !== undefined ||
    (todos?.length ?? 0) > 0;
  useSubscription(() => {
    if (!shown) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const active = document.activeElement;
      const focusInside =
        peekRef.current?.contains(active) === true || active === toplineRef.current;
      const nowhere = active === null || active === document.body;
      if (!focusInside && !(pinned && nowhere)) return;
      event.preventDefault();
      closePeek();
      toplineRef.current?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shown, pinned]);
  const openUnread = (item: UnreadResult) => {
    unread.read(item.key);
    closePeek();
    if (item.tone === "reply") {
      useCompanion.getState().showSheet({
        kind: "reply",
        threadId: item.threadId,
        messageId: item.eventId,
        title: item.title,
        ...(item.workspace === undefined ? {} : { workspace: item.workspace }),
      });
    } else {
      openTask({
        id: item.threadId,
        title: item.title,
        workspace: item.workspace,
      });
    }
  };
  const showStatusMark =
    quiet === undefined &&
    (running || displayLine.tone === "needs" || displayLine.tone === "stuck");
  const showUnreadMark = unread.items.length > 0 && !showStatusMark;
  const accessibleTopLine =
    status !== undefined && unreadLabel !== undefined
      ? `${status.text}, ${unreadLabel}`
      : displayLine.text;
  return (
    <div
      className="contents"
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") enter();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") leave();
      }}
    >
      <div className="companion-toprow flex min-w-0 shrink-0 items-center gap-1.5">
        <button
          data-stack={Boolean(stack) || undefined}
          ref={toplineRef}
          type="button"
          data-testid="companion-topline"
          data-tone={displayLine.tone}
          aria-expanded={shown}
          aria-label={`${quiet === undefined ? topic : "Gram"}, ${accessibleTopLine}`}
          disabled={!hasMore}
          onWheel={() => {
            setInside(true);
            setEager(true);
          }}
          onClick={() => {
            if (open && !pinned) {
              setPinned(true);
              return;
            }
            setPinned(!pinned);
          }}
          className="companion-topline flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-meta text-muted-foreground outline-none focus-visible:focus-ring"
        >
          <strong className="companion-topic truncate font-semibold text-foreground">
            {quiet === undefined ? topic : "Gram"}
          </strong>
          {showStatusMark && displayLine.tone === "needs" && (
            <span
              aria-hidden
              className="companion-top-mark size-1.5 shrink-0 rounded-full bg-foreground"
            />
          )}
          {showStatusMark && displayLine.tone !== "needs" && (
            <span
              data-testid="companion-working"
              data-running={running || undefined}
              className={cn(
                "grid size-4 shrink-0 place-items-center",
                TOP_TONE[displayLine.tone],
                displayLine.tone !== "stuck" && "companion-top-mark",
              )}
            >
              <CompanionGlyph kind="working" live={running} />
            </span>
          )}
          {showUnreadMark && (
            <span
              aria-hidden
              data-testid="companion-unread-mark"
              className="companion-top-mark grid size-4 shrink-0 place-items-center text-muted-foreground"
            >
              <span className="size-1.5 rounded-full bg-muted-foreground" />
            </span>
          )}
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              displayLine.tone === "needs" && "text-status-needs",
            )}
          >
            {displayLine.text}
          </span>
          {status !== undefined && unread.items.length > 0 && (
            <span
              data-testid="companion-unread-count"
              className="shrink-0 font-mono text-meta text-muted-foreground"
            >
              {unread.items.length} ready
            </span>
          )}
        </button>
        {icons}
      </div>
      {shown && hasMore && (
        <div
          ref={(node) => {
            peekRef.current = node;
            return placePeek(node);
          }}
          data-testid="companion-peek"
          data-pinned={pinned || undefined}
          className="companion-peek absolute inset-x-2 z-10 flex flex-col gap-2 overflow-y-auto overscroll-contain rounded-xl p-2.5"
        >
          {offerActivity && <ActivityButton activity={activity} onOpen={closePeek} />}
          <UnreadList items={unread.items} onOpen={openUnread} onDismiss={unread.read} />
          {stack}
          <PlanList plan={plan} todos={todos} />
          <Tasks tasks={tasks} />
          {hosts.map((summary) => (
            <HostCard key={summary.thread.id} summary={summary} />
          ))}
        </div>
      )}
    </div>
  );
}

function ActivityButton({ activity, onOpen }: { activity: ActivityControl; onOpen?: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label="Show activity"
      data-testid="companion-activity-tool"
      onClick={() => {
        onOpen?.();
        showActivity(activity.keys);
      }}
      className="companion-tool self-start"
    >
      Activity
    </Button>
  );
}

/** Work in progress is available under More. */
export function ActivityTool({
  threadId,
  working,
  plan,
  tasks,
  activity,
}: {
  threadId: ThreadId;
  working: boolean;
  plan: CompanionPlan | undefined;
  tasks: readonly CompanionTask[];
  activity: ActivityControl;
}) {
  const step = activeTool(useThreadFeed(threadId, (s) => s.messages));
  if (
    !activity.folded &&
    !activity.fresh &&
    !working &&
    step === undefined &&
    plan === undefined &&
    tasks.length === 0
  )
    return null;
  return <ActivityButton activity={activity} />;
}

function UnreadList({
  items,
  onOpen,
  onDismiss,
}: {
  items: readonly UnreadResult[];
  onOpen: (item: UnreadResult) => void;
  onDismiss: (key: string) => void;
}) {
  if (items.length === 0) return null;
  const ordered = items.toReversed();
  return (
    <section
      data-testid="companion-unread"
      aria-label="Unread results"
      className="flex flex-col gap-0.5"
    >
      <h2 className="flex justify-between text-meta text-subtle">
        <span>Unread</span>
        <span className="font-mono">{items.length}</span>
      </h2>
      {ordered.map((item) => (
        <div key={item.key} className="group/unread flex min-w-0 items-center gap-1">
          <button
            type="button"
            data-testid="companion-unread-item"
            data-tone={item.tone}
            data-workspace-id={item.workspaceId}
            data-thread-id={item.threadId}
            onClick={() => onOpen(item)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-meta outline-none hover:bg-surface-2 focus-visible:focus-ring"
          >
            <StatusDot state={item.tone === "done" ? "done" : "idle"} still />
            <span className="min-w-0 flex-1 truncate">
              {item.workspace !== undefined && (
                <span className="text-subtle">{item.workspace} · </span>
              )}
              {item.tone === "done" ? item.title : item.text}
            </span>
            <span className="max-w-20 shrink-0 truncate text-subtle">
              {item.tone === "done" ? "done" : "reply"}
            </span>
          </button>
          <button
            type="button"
            data-testid="companion-unread-dismiss"
            aria-label={`Mark ${item.title} as read`}
            onClick={() => onDismiss(item.key)}
            className="grid size-5 shrink-0 place-items-center rounded-2xs text-subtle opacity-60 outline-none group-hover/unread:opacity-100 hover:bg-surface-2 hover:text-foreground focus-visible:opacity-100 focus-visible:focus-ring"
          >
            <X aria-hidden className="size-3" />
          </button>
        </div>
      ))}
    </section>
  );
}

const PLAN_MARK = { completed: "✓", inProgress: "•", pending: "○", cancelled: "–" } as const;
const STEP_MARK = { done: "✓", doing: "•", todo: "○" } as const;

function Tasks({ tasks }: { tasks: readonly CompanionTask[] }) {
  if (tasks.length === 0) return null;
  const shown = tasks;
  return (
    <section data-testid="companion-tasks" aria-label="Tasks" className="flex flex-col gap-0.5">
      <h2 className="flex justify-between text-meta text-subtle">
        <span>Tasks</span>
      </h2>
      {shown.map((task) => (
        <div key={task.id} className="group/task flex min-w-0 items-center gap-1">
          <button
            type="button"
            data-testid="companion-task"
            data-phase={task.phase}
            onClick={() => openTask(task)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-meta hover:bg-surface-2"
          >
            <StatusDot state={TASK_DOT[task.phase]} still={task.phase !== "doing"} />
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                task.phase === "done" && "text-muted-foreground",
              )}
            >
              {task.title}
            </span>
            <span
              className={cn(
                "max-w-28 shrink-0 truncate",
                task.phase === "needs"
                  ? "text-status-needs"
                  : task.phase === "failed"
                    ? "text-destructive"
                    : "text-subtle",
              )}
            >
              {TASK_EDGE[task.phase](task)}
            </span>
          </button>
          {task.phase === "failed" && (
            <button
              type="button"
              data-testid="companion-task-dismiss"
              aria-label={`Dismiss ${task.title}`}
              onClick={() => useCompanion.getState().dismiss(endingKey(task))}
              className="grid size-5 shrink-0 place-items-center rounded-2xs text-subtle opacity-60 outline-none group-hover/task:opacity-100 hover:bg-surface-2 hover:text-foreground focus-visible:focus-ring"
            >
              <X aria-hidden className="size-3" />
            </button>
          )}
        </div>
      ))}
    </section>
  );
}

const TASK_DOT = { doing: "working", needs: "needs", done: "done", failed: "error" } as const;

const TASK_EDGE: Record<CompanionTask["phase"], (task: CompanionTask) => string> = {
  doing: (task) => task.progress ?? "running",
  needs: () => "asks you",
  done: () => "done",
  failed: (task) => (task.blocked === true ? "blocked" : "failed"),
};

function PlanList({
  plan,
  todos,
}: {
  plan: CompanionPlan | undefined;
  todos: readonly PlanItem[] | undefined;
}) {
  if (plan !== undefined) {
    return (
      <section
        data-testid="companion-plan"
        aria-label="Plan"
        className="flex flex-col gap-0.5 text-meta"
      >
        <h2 className="flex min-w-0 justify-between gap-2 text-subtle">
          <span className="truncate">{plan.title}</span>
          {plan.total > 0 ? (
            <span className="shrink-0 font-mono">
              {plan.done} of {plan.total}
            </span>
          ) : (
            plan.current !== undefined && <span className="truncate">{plan.current}</span>
          )}
        </h2>
        <ol className="flex flex-col gap-0.5">
          {plan.steps.map((step, index) => (
            <li
              key={index}
              className={cn(
                "flex min-w-0 gap-1.5",
                step.status === "done" ? "text-subtle" : "text-muted-foreground",
                step.status === "doing" && "text-foreground",
              )}
            >
              <span aria-hidden>{STEP_MARK[step.status]}</span>
              <span className="truncate">{step.text}</span>
            </li>
          ))}
        </ol>
      </section>
    );
  }
  if (todos === undefined || todos.length === 0) return null;
  return (
    <ol data-testid="companion-plan" className="flex flex-col gap-0.5 text-meta">
      {todos.map((item, index) => (
        <li
          key={index}
          className={cn(
            "flex min-w-0 gap-1.5",
            item.status === "completed" || item.status === "cancelled"
              ? "text-subtle"
              : "text-muted-foreground",
          )}
        >
          <span aria-hidden>{PLAN_MARK[item.status]}</span>
          <span className="truncate">
            {item.status === "inProgress" ? (item.activeForm ?? item.content) : item.content}
          </span>
        </li>
      ))}
    </ol>
  );
}

function HostCard({ summary }: { summary: ThreadSummary }) {
  const live = summary.status === "running" || summary.status === "starting";
  return (
    <button
      type="button"
      data-testid="companion-host"
      onClick={() => openTask({ id: summary.thread.id, title: summary.thread.title })}
      className="companion-inset flex cursor-pointer flex-col gap-1 rounded-xl px-2.5 py-2 text-left text-meta hover:bg-surface-2"
    >
      <span className="flex min-w-0 items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <StatusDot state={live ? "working" : summary.status === "error" ? "error" : "idle"} />
          <strong className="truncate font-semibold">{summary.thread.title}</strong>
        </span>
        <span className="shrink-0 text-subtle">{hostLabel(summary)}</span>
      </span>
    </button>
  );
}
