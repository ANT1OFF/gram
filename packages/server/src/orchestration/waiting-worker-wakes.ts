import * as Effect from "effect/Effect";
import type * as Semaphore from "effect/Semaphore";
import type { ThreadWakesShape } from "../wakes/thread-wakes.ts";
import type { HeavyTurnsDeps } from "./heavy-turns-coordinator.ts";
import type { OrchestrationShape } from "./service/shape.ts";

/**
 * A worker's own wake, set as `schedule_wake` sets one (in its workspace's outbox where its
 * orchestrator keeps its wakes, else its own), for one told to wait its turn for a heavy step: it
 * outlives a restart of the server, so the worker asks again if its turn's note never comes.
 */
export const waitingWorkerWakes = ({
  orchestration,
  threadWakes,
  lock,
}: {
  readonly orchestration: Pick<
    OrchestrationShape,
    "keepsWakesOf" | "scheduleWake" | "pendingWakesOf" | "cancelWake"
  >;
  readonly threadWakes: Pick<ThreadWakesShape, "schedule" | "pendingOf" | "cancel">;
  readonly lock: Semaphore.Semaphore;
}): HeavyTurnsDeps["fallbackWake"] => ({
  set: (thread, at, note): Effect.Effect<string | undefined> =>
    lock
      .withPermits(1)(
        Effect.gen(function* () {
          const wake = { at: new Date(at).toISOString(), note };
          return (yield* orchestration.keepsWakesOf(thread))
            ? yield* orchestration.scheduleWake(thread, wake, yield* threadWakes.pendingOf(thread))
            : yield* threadWakes.schedule(
                thread,
                wake,
                yield* orchestration.pendingWakesOf(thread),
              );
        }),
      )
      .pipe(
        Effect.map((set) => set.id),
        Effect.catch((error) =>
          Effect.logWarning("couldn't set a waiting worker's wake").pipe(
            Effect.annotateLogs({ threadId: thread, error: error.message }),
            Effect.as(undefined),
          ),
        ),
      ),
  cancel: (thread, id) =>
    Effect.gen(function* () {
      const own = yield* threadWakes.cancel(thread, id);
      if (own.cancelled === 0) yield* orchestration.cancelWake(thread, id).pipe(Effect.ignore);
    }),
});
