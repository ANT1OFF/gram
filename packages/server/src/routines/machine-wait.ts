import type { RoutineMachine, RoutineRun } from "@gram/contracts";
import * as Duration from "effect/Duration";

/**
 * How long a due run waits for a stopped machine to be started. Past it the run goes ahead and is
 * recorded with what stopped it, as for a machine nobody starts.
 */
export const ROUTINE_MACHINE_WAIT = Duration.minutes(10);
/** How soon a run that waits for its machine looks again. */
export const ROUTINE_MACHINE_LOOK = Duration.seconds(5);
/** What Run now says while its machine is away. */
export const ROUTINE_MACHINE_AWAY =
  "Its machine is offline. If it can be started from here, it is starting now: run the routine again in a minute.";

const WAIT_MS = Duration.toMillis(ROUTINE_MACHINE_WAIT);
const GIVE_UP_WITHIN_MS = Duration.toMillis("2 minutes");
const QUIET_FROM_MS = Duration.toMillis("1 hour");
const QUIET_MOST_MS = Duration.toMillis("12 hours");

/** Whether a due run waits for its machine now. */
export const waitsForMachine = (machine: RoutineMachine | undefined, now: number): boolean =>
  machine?.askedAt !== undefined && now - machine.askedAt < WAIT_MS;

/**
 * When the wait of a due run whose machine is away began: before now for one under way, now for a
 * new one. Undefined when the run goes ahead without the machine: it waited its time, or the last
 * runs that had the machine started failed, and it is left alone for an hour, then two, up to 12.
 */
export const machineAskedAt = (
  machine: RoutineMachine | undefined,
  now: number,
): number | undefined => {
  const { askedAt, misses = 0, failedAt = 0 } = machine ?? {};
  if (askedAt !== undefined && now - askedAt < WAIT_MS) return askedAt;
  if (askedAt !== undefined && now - askedAt < WAIT_MS + GIVE_UP_WITHIN_MS) return undefined;
  const quiet = misses === 0 ? 0 : Math.min(QUIET_FROM_MS * 2 ** (misses - 1), QUIET_MOST_MS);
  return now < failedAt + quiet ? undefined : now;
};

/** When a wait that began at `askedAt` ends. */
export const machineWaitEnd = (askedAt: number): number => askedAt + WAIT_MS;

/** What is kept of the machine after a run: how many it was started for in a row that failed. */
export const machineAfter = (
  machine: RoutineMachine | undefined,
  ran: RoutineRun,
): RoutineMachine | undefined => {
  if (ran.outcome !== "failed") return undefined;
  if (machine?.askedAt === undefined) return machine;
  return { misses: (machine.misses ?? 0) + 1, failedAt: ran.at };
};
