import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

/**
 * Asked before a limit wait's timer resumes its thread: `true` holds it back, as a user's hold on a
 * worker or a paused workspace does. The thread stays waiting and is asked again a minute later.
 */
export type ResumeHold = (thread: Thread) => Effect.Effect<boolean>;

/**
 * Asked before an idle thread's queued input or system delivery starts a turn: `true` keeps it all
 * waiting, as the user's pause of a worker's feature does, until `releaseQueue` is called for the
 * thread. One that fails holds too.
 */
export type QueueHold = (thread: Thread) => Effect.Effect<boolean>;

/**
 * Asked before a system delivery is steered into the thread's running turn: `true` leaves it waiting,
 * and it is asked again every few seconds while the turn runs. Once that ends, the delivery goes
 * whatever this says.
 * It is asked under the thread's lock, so it must not call a `ThreadRuntimes` method or wait on one.
 */
export type SteerHold = (threadId: ThreadId) => Effect.Effect<boolean>;

/**
 * Asked as the agent opens a turn by itself (Claude reporting on a background task): `true` stops
 * that turn at its first tool boundary, as a paused workspace does. One that fails holds too.
 */
export type TurnHold = (thread: Thread) => Effect.Effect<boolean>;

/** The `SteerHold`s of a server: adding one, and whether any keeps a delivery out. A broken one doesn't. */
export const makeSteerHolds = () => {
  const holds = new Set<SteerHold>();
  return {
    holdSteers: (hold: SteerHold): Effect.Effect<void, never, Scope.Scope> =>
      Effect.acquireRelease(
        Effect.sync(() => void holds.add(hold)),
        () => Effect.sync(() => void holds.delete(hold)),
      ),
    holdsSteers: (threadId: ThreadId): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        for (const hold of holds) if (yield* hold(threadId)) return true;
        return false;
      }).pipe(
        Effect.catchDefect((defect) =>
          Effect.logWarning("couldn't tell whether a delivery has to wait").pipe(
            Effect.annotateLogs({ threadId, defect: String(defect) }),
            Effect.as(false),
          ),
        ),
      ),
  };
};
