import { sessionHostOf, type ThreadId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Schedule from "effect/Schedule";
import type { StopResumeDeps } from "../host/stop-prepare.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { LostContinuation } from "./continue-lost.ts";

/** How long a cut turn is waited for to end with its lost machine, once the folders are back. */
export const LOSS_TOLD_WITHIN = Duration.minutes(2);
const LOSS_LOOK_EVERY = Duration.seconds(1);

interface MovedContinuationDeps {
  readonly store: Pick<ThreadStoreShape, "getThread" | "lastTurn">;
  readonly lostTurn: LostContinuation;
}

const endedLost = (store: MovedContinuationDeps["store"], threadId: ThreadId) =>
  Effect.gen(function* () {
    const thread = yield* store.getThread(threadId);
    const last = yield* store.lastTurn(threadId);
    return thread.machineIncident?.state === "lost" && last?.endedAt !== undefined
      ? thread
      : undefined;
  }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(LOSS_LOOK_EVERY),
      until: (thread) => thread !== undefined,
    }),
    Effect.timeoutOrElse({
      duration: LOSS_TOLD_WITHIN,
      orElse: () => Effect.succeed(undefined),
    }),
    Effect.catchTag("ThreadNotFound", () => Effect.succeed(undefined)),
  );

type Recovery = Parameters<NonNullable<StopResumeDeps["carryOn"]>>[1];

const carryOn = (deps: MovedContinuationDeps, threadId: ThreadId, recovery?: Recovery) =>
  Effect.gen(function* () {
    const current = () =>
      !recovery ||
      (recovery.stops.isCurrent(recovery.hostId, recovery.generation) &&
        recovery.stops.continuing(recovery.hostId).includes(threadId));
    const cut = recovery?.stops.cutTurn(recovery.hostId, threadId);
    const thread = yield* endedLost(deps.store, threadId);
    if (thread === undefined || thread.spawnedBy !== undefined || !current()) return;
    if (recovery && sessionHostOf(thread) !== recovery.hostId) return;
    if (cut && (yield* deps.store.lastTurn(threadId))?.id !== cut) return;
    if (!(yield* deps.lostTurn.owed(thread)) || !current()) return;
    yield* Effect.logInfo("a thread cut off by its machine's move is asked to go on").pipe(
      Effect.annotateLogs({ threadId }),
    );
    return yield* deps.lostTurn.send(
      threadId,
      "saved",
      undefined,
      cut && recovery
        ? {
            turnId: cut,
            hostId: recovery.hostId,
            current,
            ...(thread.machineIncident?.background === true ? { background: true } : {}),
          }
        : undefined,
    );
  }).pipe(
    Effect.tap((sent) =>
      Effect.sync(() => {
        if (sent !== false)
          recovery?.stops.continued(recovery.hostId, threadId, recovery.generation);
      }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("couldn't carry on a thread its machine's move cut off", cause).pipe(
        Effect.annotateLogs({ threadId }),
      ),
    ),
  );

/**
 * Carries on the threads a machine's stop cut off mid-turn, once it is back on another disk with
 * their saved folders (`StopResumeDeps.carryOn`). The folders can be back before the lost session
 * has ended the turn, so each thread is first waited for to say that its machine was lost. A
 * thread another one spawned is left to that one, which hears of the loss itself. Runs apart from
 * the caller, for as long as the scope lasts.
 */
export const makeMovedContinuation = (deps: MovedContinuationDeps) =>
  Effect.gen(function* () {
    const run = yield* FiberSet.makeRuntime<never>();
    const active = new Set<string>();
    return (threadIds: ReadonlyArray<ThreadId>, recovery?: Recovery) =>
      Effect.sync(() => {
        for (const threadId of threadIds) {
          const key = JSON.stringify([recovery?.hostId, recovery?.generation, threadId]);
          if (active.has(key)) continue;
          active.add(key);
          run(
            carryOn(deps, threadId, recovery).pipe(
              Effect.ensuring(Effect.sync(() => active.delete(key))),
              Effect.asVoid,
            ),
          );
        }
      });
  });
