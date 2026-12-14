import {
  hasRunningJob,
  effectiveCheckout,
  HostId,
  hostOf,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import type { StopMarks } from "../host/stop-marks.ts";

/**
 * How long a newly joined worker machine is kept for the worker it was started for, before any
 * thread is placed on it: the spawn that asked for it places it within this.
 */
export const WORKER_MACHINE_SETTLE_MS = 30 * 60_000;

export type UseThread = Pick<
  Thread,
  "id" | "parked" | "checkout" | "currentCheckout" | "extraCheckouts" | "runWatches" | "jobs"
>;

/** Whether any of the thread's folders, its moved and added ones included, is on the machine. */
export const placedOn = (thread: UseThread, id: string) =>
  [effectiveCheckout(thread), thread.checkout, ...(thread.extraCheckouts ?? [])].some(
    (checkout) => checkout !== undefined && hostOf(checkout) === id,
  );

/**
 * What the threads say of a hosted worker machine: whether its registration may be forgotten.
 * Only when every thread placed on it is archived, none of them has a wake pending (`waking`, a
 * plain thread's or a worker's) or a run watched for it (`runWatches`, held across an archive),
 * or anything going on in its session (`busy`), and it joined at least
 * `WORKER_MACHINE_SETTLE_MS` ago. A thread that isn't archived keeps it, finished or not: it can
 * be taken up again. Every thread is read (`threadsSnapshot` fails closed on a row it can't).
 */
export const threadsLetGo = (
  machine: { readonly id: string; readonly joinedAt?: number | undefined },
  threads: ReadonlyArray<UseThread>,
  waking: ReadonlySet<ThreadId>,
  busy: (thread: ThreadId) => boolean,
  now: number,
): boolean => {
  if (machine.joinedAt === undefined || now - machine.joinedAt < WORKER_MACHINE_SETTLE_MS)
    return false;
  return threads.every(
    (thread) =>
      !placedOn(thread, machine.id) ||
      (thread.parked === true &&
        !hasRunningJob(thread) &&
        (thread.runWatches?.length ?? 0) === 0 &&
        !waking.has(thread.id) &&
        !busy(thread.id)),
  );
};

/**
 * Whether the machine's stop marks let it go: nothing waits for it to be started, no resume is
 * owed on it, its stop isn't held, and no thread, archived or not, waits on or rests for its stop.
 */
export const stopsLetGo = (
  stops: Pick<StopMarks, "wanted" | "owes" | "holding" | "awaited" | "restedOf">,
  id: string,
): boolean => {
  const host = HostId.make(id);
  return (
    !stops.wanted(host) &&
    !stops.owes(host) &&
    !stops.holding(host) &&
    stops.awaited(host).size === 0 &&
    stops.restedOf(host).length === 0
  );
};
