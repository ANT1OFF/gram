import type {
  BackgroundTaskKind,
  CompactionActivity,
  CompletedReason,
  Thread,
  ThreadStatus,
  ThreadSummary,
} from "@gram/contracts";
import { MACHINE_LOST_TAG, machineLostLine } from "@/thread/saved-work-words";
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  Layers,
  MessageSquareWarning,
  type LucideIcon,
} from "lucide-react";

import { firstLine } from "@/lib/format";
import { Spinner } from "@/motion/spinner";
import { STATUS_WORDS } from "@/orchestration/status-words";
import { startingHint, WAIT_WORDS } from "@/thread/awaiting-machine-model";
import { machineMoveLabel } from "@/thread/machine-move-words";

import type { Attention, AttentionReason } from "./attention";

/** Something running under a thread that isn't its own turn: agent work it left, or a terminal's. */
export interface RunningWork {
  readonly kind: BackgroundTaskKind | "terminal";
  /** What it is, in a line: a subagent's description, the start of a command. */
  readonly label: string;
  /** A subagent's type. */
  readonly detail?: string | undefined;
}

const NONE: readonly RunningWork[] = [];

const compactingLabel = (compaction: CompactionActivity): string =>
  compaction.trigger === "manual"
    ? "Compacting context (/compact)"
    : compaction.trigger === "auto"
      ? "Compacting context to make room"
      : "Compacting context";

/** The agent's background tasks, then what runs in the thread's terminals. */
export const runningWork = (
  summary: Pick<ThreadSummary, "background" | "terminalProcesses">,
): readonly RunningWork[] => {
  const tasks = summary.background ?? [];
  const processes = summary.terminalProcesses ?? [];
  if (tasks.length === 0 && processes.length === 0) return NONE;
  return [
    ...tasks.map((task): RunningWork => ({
      kind: task.kind,
      label: firstLine(
        task.kind === "subagent" ? task.description : task.command || task.description,
      ),
      detail: task.subagentType,
    })),
    ...processes.map((p): RunningWork => ({ kind: "terminal", label: firstLine(p.command) })),
  ];
};

const WORK_NOUN: Record<RunningWork["kind"], readonly [string, string]> = {
  subagent: ["a subagent", "subagents"],
  shell: ["a background shell", "background shells"],
  workflow: ["a workflow", "workflows"],
  mcp: ["an MCP task", "MCP tasks"],
  other: ["a background task", "background tasks"],
  terminal: ["a terminal process", "terminal processes"],
};

/** "Running: 2 subagents and a background shell". */
export const runningSummary = (work: readonly RunningWork[]): string => {
  const counts = new Map<RunningWork["kind"], number>();
  for (const item of work) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, n]) =>
    n === 1 ? WORK_NOUN[kind][0] : `${n} ${WORK_NOUN[kind][1]}`,
  );
  const list =
    parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `Running: ${list}`;
};

/**
 * Glyph shape + text label per runtime status, so status never relies on colour alone. The words are
 * the status dots' few (`STATUS_WORDS`): running, stopped, failed, and needs you by what it needs.
 */
export const STATUS_DISPLAY: Record<
  ThreadStatus,
  { icon: LucideIcon; label: string; tone: string }
> = {
  cold: { icon: CircleDashed, label: STATUS_WORDS.idle, tone: "text-status-idle" },
  starting: { icon: Spinner, label: "Starting…", tone: "text-status-working" },
  idle: { icon: CircleDot, label: STATUS_WORDS.idle, tone: "text-status-idle" },
  running: { icon: Spinner, label: STATUS_WORDS.working, tone: "text-status-working" },
  needsApproval: { icon: CircleAlert, label: "Needs approval", tone: "text-status-needs" },
  needsInput: { icon: CircleAlert, label: "Needs input", tone: "text-status-needs" },
  error: { icon: CircleAlert, label: STATUS_WORDS.error, tone: "text-destructive" },
  ended: { icon: CircleCheck, label: STATUS_WORDS.idle, tone: "text-muted-foreground" },
};

const COMPLETED_REASON: Record<CompletedReason, string> = {
  agent: "marked done by the agent",
  user: "marked done by you",
  prMerged: "PR merged",
};

const ATTENTION_ICON: Record<AttentionReason, LucideIcon> = {
  ciFailed: CircleX,
  changesRequested: MessageSquareWarning,
};

/**
 * The activity line to show: what the thread is doing while it works, or while it's idle, what a
 * subagent still running in the background is doing.
 *
 * `detail` is the live status event's and `activity` the snapshot's. An empty `detail` is an event
 * saying there is no longer anything to show, so it wins over the snapshot: falling back would keep
 * a finished background subagent "working" for any thread first seen mid-task.
 */
export const activityLine = (
  status: ThreadStatus,
  detail: string | undefined,
  activity: string | undefined,
): string | undefined =>
  status === "running" || status === "starting" || status === "idle"
    ? (detail ?? activity) || undefined
    : undefined;

/** Idle, but a background subagent is still working, so rows and headers show the working glyph. */
export const backgroundWorking = (status: ThreadStatus, activity: string | undefined): boolean =>
  status === "idle" && activity !== undefined;

const completedTitle = (thread: Thread): string | undefined =>
  thread.completedAt === undefined
    ? undefined
    : thread.completedReason
      ? `Completed: ${COMPLETED_REASON[thread.completedReason]}`
      : "Completed";

/** What a row's status glyph shows, and the words behind it for the tooltip and screen readers. */
export interface RowStatus {
  readonly icon: LucideIcon;
  readonly tone: string;
  readonly label: string;
  readonly title: string;
  readonly working: boolean;
  /** How much runs under the thread, when that is what the glyph shows. */
  readonly running?: number | undefined;
  /** The thread is compacting its context, which `title` says in full. */
  readonly compacting?: true | undefined;
}

/**
 * The glyph's hint: its title, and while it works, what it is doing. A compaction's title says
 * that already, so the activity line would only repeat it.
 */
export const statusHint = (display: RowStatus, activity: string | undefined): string =>
  activity && display.working && display.compacting !== true
    ? `${display.title}: ${activity}`
    : display.title;

const TITLE_WORK = 6;

/**
 * A row's glyph is its only status cue, so it has to carry what the text line used to: a background
 * subagent reads as working, and a completed thread at rest gets the check rather than the idle dot
 * it would otherwise share with every other quiet thread, whatever completed it, a merge included.
 * Completion never hides a live status.
 * A thread at rest with work running under it (`runningWork`) takes the stacked glyph instead, so
 * the spinner means its own turn and nothing else. Unseen `attention` takes the glyph of a quiet
 * thread, since it is why the row sits under Needs you; behind a working or stacked glyph the row
 * draws it among its chips instead (`ATTENTION_ICON`). A running thread that is compacting its
 * context says so in place of the generic Working, and one whose machine is being replaced says
 * Moving (`Thread.machineMove`): it carries on by itself. A thread started before its machine says its
 * wait before anything else: that its machine is starting (with how many messages wait, `waits`),
 * or that none came.
 */
export const rowStatus = (
  thread: Thread,
  status: ThreadStatus,
  activity: string | undefined,
  attention?: Attention | undefined,
  work: readonly RunningWork[] = NONE,
  compaction?: CompactionActivity | undefined,
  waits = 0,
): RowStatus => {
  if (thread.awaitingMachine !== undefined) {
    return thread.awaitingMachine.failed === undefined
      ? {
          icon: Spinner,
          tone: "text-status-working",
          label: WAIT_WORDS.rowStarting,
          title: startingHint(waits),
          working: true,
        }
      : {
          icon: CircleAlert,
          tone: "text-destructive",
          label: WAIT_WORDS.rowFailed,
          title: WAIT_WORDS.rowFailedHint,
          working: false,
        };
  }
  if (status === "error" && thread.lastError?.machineLost !== undefined) {
    const line = machineLostLine(thread.lastError, thread.savedWork);
    return {
      ...STATUS_DISPLAY.error,
      label: MACHINE_LOST_TAG,
      title: `${line.charAt(0).toUpperCase()}${line.slice(1)}`,
      working: false,
    };
  }
  if (thread.machineMove !== undefined && (status === "running" || status === "starting")) {
    return {
      icon: Spinner,
      tone: "text-status-working",
      label: "Moving",
      title: machineMoveLabel(thread.machineMove),
      working: true,
    };
  }
  if (status === "running" && compaction !== undefined) {
    return {
      ...STATUS_DISPLAY.running,
      label: "Compacting",
      title: compactingLabel(compaction),
      working: true,
      compacting: true,
    };
  }
  if (status === "running") {
    const { label } = STATUS_DISPLAY.running;
    return { ...STATUS_DISPLAY.running, title: label, working: true };
  }
  if (work.length > 0 && (status === "idle" || status === "cold" || status === "ended")) {
    const label = runningSummary(work);
    const lines = work
      .slice(0, work.length > TITLE_WORK + 1 ? TITLE_WORK : work.length)
      .map((w) => `• ${w.label}${w.detail === undefined ? "" : ` (${w.detail})`}`);
    if (lines.length < work.length) lines.push(`and ${work.length - lines.length} more`);
    return {
      icon: Layers,
      tone: "text-status-working",
      label,
      title: [label, ...lines].join("\n"),
      working: false,
      running: work.length,
    };
  }
  if (backgroundWorking(status, activity)) {
    const { label } = STATUS_DISPLAY.running;
    return { ...STATUS_DISPLAY.running, title: label, working: true };
  }
  if (attention !== undefined) {
    const { label, reason } = attention;
    return {
      icon: ATTENTION_ICON[reason],
      tone: "text-destructive",
      label,
      title: label,
      working: false,
    };
  }
  const resting = status === "idle" || status === "cold" || status === "ended";
  if (resting && thread.completedAt !== undefined) {
    const label = STATUS_WORDS.done;
    return {
      icon: CircleCheck,
      tone: "text-success",
      label,
      title: completedTitle(thread) ?? label,
      working: false,
    };
  }
  if (resting && profileRunDone(thread)) {
    const label = STATUS_WORDS.done;
    return {
      icon: CircleCheck,
      tone: "text-success",
      label,
      title: "Completed: its task ran to the end",
      working: false,
    };
  }
  const display = STATUS_DISPLAY[status];
  return { ...display, title: display.label, working: false };
};

/**
 * A thread started from a profile is a run of one task, given as it started: at rest after its
 * session ran, with no error, the task is done, as the profile's supplier records it. It is not
 * stopped the way a conversation at rest waits on its person. An orchestrator's profile rests
 * between its turns, so it is left out.
 */
export const profileRunDone = (
  thread: Pick<Thread, "profile" | "role" | "lastError" | "agentSessionId" | "agentSessionUnused">,
): boolean =>
  thread.profile !== undefined &&
  thread.role !== "orchestrator" &&
  thread.lastError === undefined &&
  thread.agentSessionId !== undefined &&
  thread.agentSessionUnused !== true;

/** How long a resting row stays as it is before it fades. */
export const SETTLED_AFTER_MS = 86_400_000;

/** Whether a row has rested for a day: nothing runs under it and nothing waits on the user. */
export const settledRow = (
  status: ThreadStatus,
  display: Pick<RowStatus, "working" | "running">,
  lastActivityAt: number,
  now: number,
): boolean =>
  (status === "idle" || status === "cold" || status === "ended") &&
  !display.working &&
  display.running === undefined &&
  now - lastActivityAt >= SETTLED_AFTER_MS;

/**
 * A thread's status as every row, header and list draws it: `rowStatus` over its summary, so work
 * running under it, a compaction and its completion show wherever it does. `detail` is its live
 * activity line where the caller reads it; without it the snapshot's stands.
 */
export const threadStatusOf = (
  summary: Pick<
    ThreadSummary,
    "thread" | "status" | "activity" | "background" | "terminalProcesses" | "compaction"
  > &
    Partial<Pick<ThreadSummary, "queue">>,
  detail?: string | undefined,
  attention?: Attention | undefined,
): RowStatus =>
  rowStatus(
    summary.thread,
    summary.status,
    activityLine(summary.status, detail, summary.activity),
    attention,
    runningWork(summary),
    summary.compaction,
    summary.queue?.length ?? 0,
  );
