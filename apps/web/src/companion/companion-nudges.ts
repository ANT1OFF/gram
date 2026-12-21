import type { CompanionTask, Drop, FollowedReply } from "./companion-model";

/**
 * How loudly something the companion noticed speaks: an urgent one drops out of the icon, a normal
 * one only counts on the badge and names itself in the hover hint, a quiet one stays in Activity.
 */
export type Urgency = "urgent" | "normal" | "quiet";

/** Asks and failures block work, so they are urgent; finished work and replies can wait. */
export const urgencyOf = (drop: Pick<Drop, "tone">): Urgency =>
  drop.tone === "needs" || drop.tone === "failed" ? "urgent" : "normal";

/**
 * Why the companion keeps its drops to itself right now. `unknown`: its window hasn't heard yet
 * from the shell what the desktop is doing (just opened or reloaded), so it may be shared.
 */
export type QuietReason = "fullscreen" | "sharing" | "meeting" | "dnd" | "unknown";

/** What the desktop around the companion is doing, as the shell sees it. */
export interface Surroundings {
  /** The focused window is fullscreen. */
  readonly fullscreen: boolean;
  /** The screen is being shared or recorded. */
  readonly sharing: boolean;
  /** The window classes open on a visible workspace, lower-cased. */
  readonly classes: readonly string[];
}

export const CALM: Surroundings = { fullscreen: false, sharing: false, classes: [] };

/** The meeting apps the companion stays quiet for until the person edits the list. */
export const DEFAULT_MEETING_APPS: readonly string[] = [
  "zoom",
  "teams-for-linux",
  "microsoft teams",
  "webex",
  "discord",
];

/** Do not disturb: off, until a time (epoch ms), or until turned off. */
export type DoNotDisturb = { readonly until: number } | { readonly until: "off" } | undefined;

export const dndOn = (dnd: DoNotDisturb, now: number): boolean =>
  dnd !== undefined && (dnd.until === "off" || dnd.until > now);

/** The meeting app a class list holds, matched whole or as a prefix (`zoom` matches `zoom.real`). */
export function meetingIn(classes: readonly string[], apps: readonly string[]): string | undefined {
  const wanted = apps.map((each) => each.trim().toLowerCase()).filter((each) => each !== "");
  return classes.find((each) => {
    const name = each.toLowerCase();
    return wanted.some((app) => name === app || name.startsWith(`${app}.`));
  });
}

/** Why it is quiet now, the strongest reason first, or nothing; `around` unknown is quiet. */
export function quietReason(
  around: Surroundings | undefined,
  dnd: DoNotDisturb,
  meetingApps: readonly string[],
  now: number,
): QuietReason | undefined {
  if (dndOn(dnd, now)) return "dnd";
  if (around === undefined) return "unknown";
  if (around.sharing) return "sharing";
  if (around.fullscreen) return "fullscreen";
  if (meetingIn(around.classes, meetingApps) !== undefined) return "meeting";
  return undefined;
}

/** The choices the menu and the tray offer. */
export type DndChoice = "30m" | "1h" | "morning" | "off-until-turned-off" | "end";

const MORNING_HOUR = 8;

/** Do not disturb for a choice made at `now`; `morning` is 08:00 the next day it hasn't passed. */
export function dndFor(choice: DndChoice, now: number): DoNotDisturb {
  if (choice === "end") return undefined;
  if (choice === "off-until-turned-off") return { until: "off" };
  if (choice === "30m") return { until: now + 30 * 60_000 };
  if (choice === "1h") return { until: now + 60 * 60_000 };
  const morning = new Date(now);
  morning.setHours(MORNING_HOUR, 0, 0, 0);
  if (morning.getTime() <= now) morning.setDate(morning.getDate() + 1);
  return { until: morning.getTime() };
}

/** A stored do-not-disturb, anything else reads as off. */
export function readDnd(value: unknown): DoNotDisturb {
  if (value === null || typeof value !== "object" || !("until" in value)) return undefined;
  const { until } = value;
  if (until === "off") return { until: "off" };
  return typeof until === "number" && Number.isFinite(until) ? { until } : undefined;
}

/**
 * Urgent drops held back while it is quiet, oldest first, each once. One that no longer stands (the
 * ask was answered, the failure dismissed) leaves the queue without ever showing.
 */
export interface NudgeQueue {
  readonly waiting: readonly Drop[];
}

export const EMPTY_QUEUE: NudgeQueue = { waiting: [] };

export const enqueue = (queue: NudgeQueue, drop: Drop): NudgeQueue =>
  queue.waiting.some((each) => each.key === drop.key)
    ? queue
    : { waiting: [...queue.waiting, drop] };

/** Keeps only what still stands. */
export const prune = (queue: NudgeQueue, stands: (drop: Drop) => boolean): NudgeQueue => {
  const waiting = queue.waiting.filter(stands);
  return waiting.length === queue.waiting.length ? queue : { waiting };
};

/** The next drop to show once the quiet ends, and the queue without it. */
export function release(queue: NudgeQueue): { readonly next?: Drop; readonly queue: NudgeQueue } {
  const [next, ...rest] = queue.waiting;
  return next === undefined ? { queue } : { next, queue: { waiting: rest } };
}

/** What the companion knows at a moment, to tell what changed while the person was away. */
export interface Snapshot {
  readonly needs: readonly string[];
  /** Each task's id and phase, as `endingKey`. */
  readonly tasks: readonly string[];
  readonly replies: readonly string[];
}

export function snapshotOf(
  needs: readonly { readonly key: string }[],
  tasks: readonly Pick<CompanionTask, "id" | "phase">[],
  replies: readonly Pick<FollowedReply, "id">[],
): Snapshot {
  return {
    needs: needs.map((each) => each.key),
    tasks: tasks.map((task) => `${task.id}:${task.phase}`),
    replies: replies.map((each) => each.id),
  };
}

/** One line of the away summary. */
export interface AwayLine {
  readonly key: string;
  readonly tone: "needs" | "failed" | "done" | "reply";
  readonly text: string;
  readonly workspace?: string;
  readonly workspaceId?: string;
  /** The task it is about, to open it. */
  readonly taskId?: string;
}

export interface AwaySummary {
  readonly since: number;
  readonly until: number;
  readonly lines: readonly AwayLine[];
}

const TONE_RANK: Record<AwayLine["tone"], number> = { needs: 0, failed: 1, done: 2, reply: 3 };

const where = (source: {
  readonly workspace?: string | undefined;
  readonly workspaceId?: string | undefined;
}) => ({
  ...(source.workspace === undefined ? {} : { workspace: source.workspace }),
  ...(source.workspaceId === undefined ? {} : { workspaceId: source.workspaceId }),
});

/** Most lines the summary shows; the rest are counted. */
export const AWAY_LINES = 5;

/**
 * What changed between `before` (when the person went idle) and now: asks that came and still
 * stand, tasks that ended, and replies that came, asks first. Nothing changed is no summary.
 */
export function awaySummary(
  before: Snapshot,
  now: {
    readonly needs: readonly {
      readonly key: string;
      readonly title: string;
      readonly workspace?: string | undefined;
      readonly workspaceId?: string | undefined;
    }[];
    readonly tasks: readonly CompanionTask[];
    readonly replies: readonly FollowedReply[];
  },
  since: number,
  until: number,
): AwaySummary | undefined {
  const asks: AwayLine[] = now.needs
    .filter((item) => !before.needs.includes(item.key))
    .map((item) => ({ key: item.key, tone: "needs", text: item.title, ...where(item) }));
  const ended: AwayLine[] = now.tasks
    .filter(
      (task) =>
        (task.phase === "done" || task.phase === "failed") &&
        !before.tasks.includes(`${task.id}:${task.phase}`),
    )
    .map((task) => ({
      key: `${task.id}:${task.phase}`,
      tone: task.phase === "failed" ? "failed" : "done",
      text: task.line === undefined ? task.title : `${task.title}: ${task.line}`,
      taskId: task.id,
      ...where(task),
    }));
  const replied: AwayLine[] = now.replies
    .filter((reply) => reply.settled && !before.replies.includes(reply.id))
    .map((reply) => ({
      key: `reply:${reply.id}`,
      tone: "reply",
      text: reply.text,
      ...where(reply),
    }));
  const lines = [...asks, ...ended, ...replied].toSorted(
    (a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone],
  );
  return lines.length === 0 ? undefined : { since, until, lines };
}

/** Idle this long before a return earns a summary. */
export const AWAY_AFTER_MS = 10 * 60_000;

/** The cursor this close to the icon, with nothing urgent, fades it out of the way. */
export const NEAR_PX = 48;
/** Resting on the faded icon this long brings it back, so it can still be hovered and clicked. */
export const WAKE_DWELL_MS = 700;

/**
 * Whether the icon steps back for the cursor: only when nothing urgent shows, nothing is open, and
 * the cursor hasn't rested on it long enough to mean it.
 */
export const fades = (state: {
  readonly near: boolean;
  readonly restedMs: number;
  readonly urgent: boolean;
  readonly open: boolean;
}): boolean => state.near && !state.urgent && !state.open && state.restedMs < WAKE_DWELL_MS;

/** When each item was first seen (epoch ms), 0 for what was there when the companion started. */
export type FirstSeen = Readonly<Record<string, number>>;

const SEEN_KEEP = 400;

/** Notes the keys not seen before at `now`, or at 0 while the items are still loading. */
export function noteSeen(
  seen: FirstSeen,
  keys: readonly string[],
  now: number,
  loaded: boolean,
): FirstSeen {
  const fresh = keys.filter((key) => !(key in seen));
  if (fresh.length === 0) return seen;
  const next = { ...seen };
  for (const key of fresh) next[key] = loaded ? now : 0;
  const all = Object.keys(next);
  if (all.length <= SEEN_KEEP) return next;
  const kept = all.toSorted((a, b) => (next[b] ?? 0) - (next[a] ?? 0)).slice(0, SEEN_KEEP);
  return Object.fromEntries(kept.map((key) => [key, next[key] ?? 0]));
}

/** The keys of what the companion already knew before `since`, as an away summary's `before`. */
export function knownBefore(seen: FirstSeen, since: number): Snapshot {
  const keys = Object.keys(seen).filter((key) => (seen[key] ?? 0) < since);
  return {
    needs: keys,
    tasks: keys,
    replies: keys.flatMap((key) => (key.startsWith("reply:") ? [key.slice(6)] : [])),
  };
}

/** The keys `noteSeen` follows: asks, each task's phase, and replies. */
export const seenKeys = (now: {
  readonly needs: readonly { readonly key: string }[];
  readonly tasks: readonly Pick<CompanionTask, "id" | "phase">[];
  readonly replies: readonly Pick<FollowedReply, "id" | "settled">[];
}): readonly string[] => [
  ...now.needs.map((item) => item.key),
  ...now.tasks.map((task) => `${task.id}:${task.phase}`),
  ...now.replies.filter((reply) => reply.settled).map((reply) => `reply:${reply.id}`),
];
