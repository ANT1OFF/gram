import {
  RELEASE_MIN_AGE_DAYS,
  type RoutineState,
  type RoutineTrigger,
  type RoutineTriggerState,
  routineWhenKey,
  routineWhenText,
  type WorkspaceRoutine,
  type WorkspaceState,
} from "@gram/contracts";
import * as Duration from "effect/Duration";
import type { RoutineWatch, ToldRoutine } from "../embedding/routine-registry.ts";
import { pollEveryOf } from "./events.ts";

/**
 * How often an event routine still looks by itself when nothing may have been missed: its events
 * are watched for outside, or it waits on a release that can't be old enough sooner.
 */
export const ROUTINE_FALLBACK_LOOK = Duration.hours(24);
/** How often one looks that can't: its look says why, or a release is taken at any age. */
export const ROUTINE_SLOW_LOOK = Duration.hours(6);
/** How often one looks that never could yet: what comes before its first look is never run for. */
export const ROUTINE_FIRST_LOOK = Duration.hours(1);
/** How long GitHub's own answers may trail the event it sent: a look sooner is followed by another. */
export const ROUTINE_EVENT_LAG = Duration.minutes(1);

/**
 * What an outside scheduler can watch for in `routine`'s stead: the repository (and branch) its
 * looks settled on. None before its first look, or for an event GitHub sends no word of.
 */
export const routineWatchOf = (routine: {
  readonly on?: RoutineTrigger | undefined;
  readonly trigger?: RoutineTriggerState | undefined;
}): RoutineWatch | undefined => {
  const target = routine.trigger?.target;
  if (routine.trigger?.seeded !== true || target === undefined) return undefined;
  if (routine.on?.event === "prReady") return { event: "prReady", repo: target };
  if (routine.on?.event !== "ciFailed") return undefined;
  const at = target.indexOf("@");
  return at < 0
    ? undefined
    : { event: "ciFailed", repo: target.slice(0, at), branch: target.slice(at + 1) };
};

/**
 * When an event routine looks next on a server that is started for its waits, where every look
 * costs a start: seldom, once its events are watched for outside (`since`) and it has looked since
 * that began and since the last event it was told of (`toldAt`). Until then, as often as anywhere.
 * Seldom too while `paused`: nothing would run, and its workspace's resuming has it look at once.
 */
export const outsideLookAt = (
  routine: {
    readonly on: RoutineTrigger;
    readonly trigger?: RoutineTriggerState | undefined;
  },
  now: number,
  known: {
    readonly paused: boolean;
    readonly since: number | undefined;
    readonly toldAt: number | undefined;
    readonly dueAt: number | undefined;
  },
): number => {
  const every = Duration.toMillis(pollEveryOf(routine.on));
  const slow = Duration.toMillis(ROUTINE_SLOW_LOOK);
  const seldom = Duration.toMillis(ROUTINE_FALLBACK_LOOK);
  if (known.paused) return now + seldom;
  const { misses = 0, problem, lookedAt } = routine.trigger ?? {};
  if (misses > 0) return now + Math.min(every * 2 ** Math.min(misses - 1, 10), seldom);
  if (problem !== undefined) {
    return now + (routine.trigger?.seeded === true ? slow : Duration.toMillis(ROUTINE_FIRST_LOOK));
  }
  if (routine.on.event === "releasePublished") {
    const wait = (routine.on.minAgeDays ?? RELEASE_MIN_AGE_DAYS) >= 1 ? seldom : slow;
    return Math.max(now + 1, Math.min(now + wait, known.dueAt ?? Number.POSITIVE_INFINITY));
  }
  const settled =
    known.since !== undefined &&
    lookedAt !== undefined &&
    lookedAt >= known.since &&
    (known.toldAt === undefined || lookedAt >= known.toldAt + Duration.toMillis(ROUTINE_EVENT_LAG));
  return now + (settled ? seldom : every);
};

/**
 * An event routine's project is now of another repository, `repo`, than the one its looks settled
 * on, so the scheduler watches the wrong one until it looks. Not while its looks don't get through.
 */
export const lookedElsewhere = (
  routine: { readonly on?: RoutineTrigger | undefined; readonly trigger?: RoutineTriggerState },
  repo: string | undefined,
): boolean => {
  const { problem, misses } = routine.trigger ?? {};
  const watch = routineWatchOf(routine);
  return (
    watch !== undefined &&
    repo !== undefined &&
    problem === undefined &&
    misses === undefined &&
    watch.repo !== repo.toLowerCase()
  );
};

/** `routine` as the outside scheduler is told of it. */
export const toldRoutineOf = (
  { workspace, paused }: WorkspaceState,
  key: string,
  routine: WorkspaceRoutine,
  runs: RoutineState,
  person: string | undefined,
): ToldRoutine => {
  const state = routine.off === true ? "off" : paused === undefined ? "on" : "paused";
  const armed = state === "on" && runs.scheduleKey === routineWhenKey(routine);
  const watch = armed ? routineWatchOf({ on: routine.on, trigger: runs.trigger }) : undefined;
  return {
    key,
    workspace: workspace.id,
    workspaceName: workspace.name,
    ...(person === undefined ? {} : { person }),
    name: routine.name,
    when: routineWhenText(routine),
    state,
    ...(armed && routine.schedule !== undefined && runs.nextRunAt !== undefined
      ? { nextRunAt: new Date(runs.nextRunAt).toISOString() }
      : {}),
    ...(runs.lastRun === undefined
      ? {}
      : {
          lastRun: { at: new Date(runs.lastRun.at).toISOString(), outcome: runs.lastRun.outcome },
        }),
    ...(watch === undefined ? {} : { watch }),
  };
};
