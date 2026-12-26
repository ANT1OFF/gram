import {
  type ModelRef,
  type ProjectId,
  type RoutineClaim,
  type RoutineId,
  type RoutineRun,
  type RoutineSchedule,
  type RoutineState,
  type RoutineTrigger,
  type RoutineWhen,
  routineWhenKey,
  type ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import * as Duration from "effect/Duration";
import { localZone } from "../zone-time.ts";
import { pollEveryOf } from "./events.ts";
import { machineAfter } from "./machine-wait.ts";
import { nextRunAfter } from "./schedule.ts";

/** A routine as the engine runs it: its charter entry beside its run state. */
export interface Routine extends RoutineState {
  readonly workspaceId: WorkspaceId;
  readonly id: RoutineId;
  readonly name: string;
  readonly brief: string;
  readonly schedule?: RoutineSchedule | undefined;
  readonly on?: RoutineTrigger | undefined;
  readonly project?: ProjectId | undefined;
  readonly model?: ModelRef | undefined;
  readonly target?: "orchestrator" | undefined;
  readonly enabled: boolean;
  readonly charterGeneration: number;
}

/** When it runs, as one key: another key is another schedule or event. */
export const scheduleKeyOf = (routine: RoutineWhen) => routineWhenKey(routine);

/** When it next comes due, or next looks, counted from `at`. */
export const nextAfter = (routine: Pick<Routine, "schedule" | "on">, at: number): number =>
  routine.on !== undefined
    ? at + Duration.toMillis(pollEveryOf(routine.on))
    : nextRunAfter(routine.schedule!, at, localZone());

/** Whether its next run was reckoned for a schedule or generation it no longer has. */
export const stale = (routine: Routine) =>
  routine.nextRunAt === undefined ||
  routine.scheduleKey !== scheduleKeyOf(routine) ||
  (routine.generation ?? 0) !== routine.charterGeneration;

/** The routine with its next run reckoned from now, and its watch begun again. */
export const reckoned = (routine: Routine, now: number): Routine => {
  const { waiting: _waiting, trigger: _trigger, machine: _machine, ...rest } = routine;
  return {
    ...rest,
    nextRunAt: routine.on !== undefined ? now : nextAfter(routine, now),
    scheduleKey: scheduleKeyOf(routine),
    generation: routine.charterGeneration,
    ...(routine.on !== undefined
      ? {
          trigger:
            routine.trigger?.firedAt === undefined ? {} : { firedAt: routine.trigger.firedAt },
        }
      : {}),
  };
};

/** What the outbox keeps of it. */
export const stateOf = (routine: Routine): RoutineState => ({
  ...(routine.nextRunAt === undefined ? {} : { nextRunAt: routine.nextRunAt }),
  ...(routine.scheduleKey === undefined ? {} : { scheduleKey: routine.scheduleKey }),
  ...(routine.generation === undefined ? {} : { generation: routine.generation }),
  ...(routine.lastRun === undefined ? {} : { lastRun: routine.lastRun }),
  ...(routine.claim === undefined ? {} : { claim: routine.claim }),
  ...(routine.lastWorker === undefined ? {} : { lastWorker: routine.lastWorker }),
  ...(routine.lastHeld === undefined ? {} : { lastHeld: routine.lastHeld }),
  ...(routine.waiting === undefined ? {} : { waiting: routine.waiting }),
  ...(routine.trigger === undefined ? {} : { trigger: routine.trigger }),
  ...(routine.machine === undefined ? {} : { machine: routine.machine }),
});

/** The routine once a run was recorded: its last run, its next, and the claim still unsettled. */
export const recorded = (
  routine: Routine,
  ran: RoutineRun,
  manual: boolean,
  claim: RoutineClaim | undefined,
): Routine => {
  const {
    waiting: _waiting,
    lastRun: _lastRun,
    nextRunAt: _nextRunAt,
    claim: _claim,
    lastWorker,
    lastHeld: _lastHeld,
    machine: asked,
    ...rest
  } = routine;
  const machine = machineAfter(asked, ran);
  const nextRunAt = manual
    ? routine.nextRunAt
    : routine.enabled
      ? nextAfter(routine, ran.at)
      : undefined;
  const worker = claim?.threadId ?? (ran.outcome === "started" ? ran.threadId : lastWorker);
  const held = claim?.threadId === undefined ? claim?.heldId : undefined;
  return {
    ...rest,
    lastRun: manual ? { ...ran, manual: true } : ran,
    ...(nextRunAt === undefined ? {} : { nextRunAt }),
    ...(claim === undefined ? {} : { claim }),
    ...(worker === undefined ? {} : { lastWorker: worker }),
    ...(held === undefined ? {} : { lastHeld: held }),
    ...(machine === undefined ? {} : { machine }),
  };
};

/** The routine with its claim let go, its worker noted. */
export const withoutClaim = (routine: Routine, threadId?: ThreadId): Routine => {
  const { claim: _claim, lastHeld: _held, ...rest } = routine;
  return threadId === undefined ? rest : { ...rest, lastWorker: threadId };
};
