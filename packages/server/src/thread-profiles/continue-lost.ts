import type { Thread, ThreadId, TurnId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { ServerConfigShape } from "../config.ts";
import type { EventSinkShape } from "../embedding/event-sink.ts";
import { continuesCutTurns, leftToItsPeople } from "../orchestration/service/cut-threads.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { takeBootContinuation } from "../runtime/continuation-budget.ts";
import { CUT_AT_BOOT_KEEP_MS } from "../runtime/cut-at-boot.ts";
import { MACHINE_LOST_KEY, resumeAfterMachineLost } from "../runtime/machine-lost.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";

/**
 * What a thread moved off a machine that is gone for good is sent to pick up the turn it lost
 * there. Its session on the new machine is a new one, given the recent turns, and its folder is
 * made again from the profile, so nothing it had written is there.
 */
export const LOST_MACHINE_CONTINUATION =
  "Note: the machine this thread ran on is gone, and your last turn was cut off. You are on a new machine: your folder was made again, so files you had written there and anything you had running are gone. A call the loss cut off may have gone through all the same. Before you repeat anything that reaches outside your working folder (a push, a pull request, a comment, a message, an email, a payment, any call that changes something in another service), look whether it already happened, and don't do it twice. If you can't tell whether it happened, don't repeat it: say so in your answer. If you were waiting for an approval or an answer, it is gone: ask again. Then continue where you left off.";

/** Carries on the turn a machine gone for good took with it, once its thread has moved. */
export interface LostContinuation {
  /**
   * Whether the thread's lost turn is to be carried on: one still open, or ended within the hour
   * because its machine was lost, and not left to its people (`leftToItsPeople`). Tells the event
   * sink of the turn either way, and owes nothing its receiver has not confirmed.
   */
  readonly owed: (thread: Thread) => Effect.Effect<boolean>;
  /** Asks the moved thread to go on. A message in its queue opens it instead. */
  readonly send: (threadId: ThreadId) => Effect.Effect<void>;
}

const LOST_HEARD_WITHIN = Duration.seconds(20);

const lostRecently = (thread: Thread, now: number): boolean => {
  const lost = thread.machineIncident ?? thread.lastError?.machineLost;
  const at = lost?.at ?? (lost === undefined ? undefined : thread.lastError?.at);
  return at !== undefined && now - at < CUT_AT_BOOT_KEEP_MS;
};

export const makeLostContinuation = (
  config: Pick<ServerConfigShape, "continueCutTurns">,
  store: Pick<
    ThreadStoreShape,
    | "getOutbox"
    | "getSettings"
    | "getThread"
    | "lastTurn"
    | "listQueue"
    | "listWorkspaces"
    | "updateThread"
    | "wakeStopOf"
  >,
  runtimes: Pick<ThreadRuntimesShape, "continuationBudget" | "cutAtBoot" | "sendNotice">,
  sink: Pick<EventSinkShape, "turnsCut"> | undefined,
): LostContinuation => {
  const endedByAFailedMove = new Map<ThreadId, TurnId>();
  return {
    owed: (thread) =>
      Effect.gen(function* () {
        const last = yield* store.lastTurn(thread.id);
        if (last === undefined) return false;
        const cut =
          last.endedAt === undefined ||
          endedByAFailedMove.get(thread.id) === last.id ||
          lostRecently(thread, yield* Clock.currentTimeMillis);
        if (!cut) return false;
        const carriesOn =
          continuesCutTurns(config, yield* store.getSettings) &&
          !(yield* leftToItsPeople(store, thread));
        const heard =
          sink === undefined ||
          (yield* sink.turnsCut(
            [{ threadId: thread.id, turnId: last.id, startedAt: last.startedAt }],
            carriesOn ? LOST_HEARD_WITHIN : Duration.zero,
          ));
        if (!carriesOn) return false;
        if (!heard) {
          yield* Effect.logWarning(
            "the event sink's receiver did not confirm a turn lost with its machine; it is not carried on",
          ).pipe(Effect.annotateLogs({ threadId: thread.id }));
          return false;
        }
        endedByAFailedMove.set(thread.id, last.id);
        return true;
      }),
    send: (threadId) =>
      Effect.gen(function* () {
        endedByAFailedMove.delete(threadId);
        if ((yield* store.listQueue(threadId)).length > 0) return;
        if (!(yield* takeBootContinuation(runtimes, threadId, true))) return;
        const input = { text: LOST_MACHINE_CONTINUATION, author: "server", wordsFrom: [] } as const;
        if (yield* resumeAfterMachineLost(store, runtimes, threadId, input.text)) return;
        yield* runtimes.sendNotice(threadId, MACHINE_LOST_KEY, input);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("couldn't continue a thread whose machine was lost").pipe(
            Effect.annotateLogs({ threadId, error: error.message }),
          ),
        ),
      ),
  };
};
