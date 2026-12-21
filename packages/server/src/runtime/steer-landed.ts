import { isSteerUnconfirmed, type SteerUnconfirmed } from "@gram/agents";
import type { ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ThreadWaitsShape } from "../waits/service.ts";
import { locked, type Runtime } from "./runtime-state.ts";

const outcomeOf = (
  threadId: ThreadId,
  steer: Effect.Effect<void>,
): Effect.Effect<boolean | SteerUnconfirmed> =>
  steer.pipe(
    Effect.as(true),
    Effect.catchDefect((defect): Effect.Effect<boolean | SteerUnconfirmed> =>
      isSteerUnconfirmed(defect)
        ? Effect.logWarning("the agent may or may not have taken a steer").pipe(
            Effect.annotateLogs({ threadId }),
            Effect.as(defect),
          )
        : Effect.logWarning("the agent refused a steer").pipe(
            Effect.annotateLogs({
              threadId,
              kind: defect instanceof Error ? defect.name : typeof defect,
            }),
            Effect.as(false),
          ),
    ),
  );

/**
 * A steer that didn't land puts the thread's Waiting-on-you note back as it was `before`, and gives
 * back the waits it would have carried.
 */
export const untakenSteer = (
  waits: Pick<ThreadWaitsShape, "uncarried">,
  rt: Runtime,
  before: Runtime["noteHeard"],
) =>
  Effect.suspend(() => {
    const after = rt.noteHeard;
    rt.noteHeard = before;
    const kept = new Set((before?.woke ?? []).map((item) => item.id));
    const lost = (after?.woke ?? []).filter((item) => !kept.has(item.id));
    return waits.uncarried(rt.threadId, lost);
  });

const unlocked = <A, E>(rt: Runtime, effect: Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    rt.lock.release(1),
    () => effect,
    () => rt.lock.take(1),
  );

const settled = (rt: Runtime): Effect.Effect<void> =>
  Effect.suspend(() => {
    const gate = rt.steering;
    return gate === undefined
      ? Effect.void
      : unlocked(rt, Deferred.await(gate)).pipe(Effect.andThen(settled(rt)));
  });

/**
 * Waits, the thread's lock let go, until no steer waits on its agent, so steers go one at a time,
 * and says whether `still` holds after. Holds the lock.
 */
export const steerSettled = (rt: Runtime, still: () => boolean): Effect.Effect<boolean> =>
  settled(rt).pipe(Effect.map(still));

/**
 * Runs a session's `steer` with the thread's lock let go, so the agent's own tools and a stop can
 * take it meanwhile, and says whether it landed: `true` taken; `false` refused, so the caller may
 * deliver it later; `SteerUnconfirmed` when the agent may or may not have it, so the caller must
 * never send it again. `rt.steering` holds the next steer and the agent's events
 * (`lockedAfterSteer`) until it is decided; `untaken` runs, holding the lock, for a steer that
 * didn't land. Holds the lock, after `steerSettled`.
 */
export const steerLanded = (
  rt: Runtime,
  steer: Effect.Effect<void>,
  untaken: Effect.Effect<void>,
): Effect.Effect<boolean | SteerUnconfirmed> =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    rt.steering = gate;
    return yield* unlocked(rt, outcomeOf(rt.threadId, steer)).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          rt.steering = undefined;
          return Deferred.succeed(gate, undefined);
        }),
      ),
    );
  }).pipe(
    Effect.onInterrupt(() => untaken),
    Effect.tap((taken) => (taken === true ? Effect.void : untaken)),
  );

/**
 * Takes the queued item at `index` off the queue while it is steered, so nothing else delivers it
 * meanwhile; `putBack` returns it to about where it was.
 */
export const reserveQueued = (rt: Runtime, index: number) => {
  const item = rt.queue.splice(index, 1)[0]!;
  const putBack = Effect.sync(() => {
    rt.queue.splice(Math.min(index, rt.queue.length), 0, item);
  });
  return { item, putBack };
};

/**
 * Runs `effect` holding the thread's lock once no steer waits on its agent, as the agent's events
 * do, so what the agent says after a steer lands after the steer's message.
 */
export const lockedAfterSteer = <A, E>(
  rt: Runtime,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() => {
    const gate = rt.steering;
    return (gate === undefined ? Effect.void : Deferred.await(gate)).pipe(
      Effect.andThen(
        locked(
          rt,
          Effect.suspend(() =>
            rt.steering === undefined
              ? Effect.map(effect, Option.some)
              : Effect.succeed(Option.none<A>()),
          ),
        ),
      ),
      Effect.flatMap(
        Option.match({ onNone: () => lockedAfterSteer(rt, effect), onSome: Effect.succeed }),
      ),
    );
  });
