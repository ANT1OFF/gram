import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ServerConfigShape } from "../config.ts";
import { continuesCutTurns } from "../orchestration/service/cut-threads.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { takeBootContinuation } from "../runtime/continuation-budget.ts";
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
  /** Whether the thread has such a turn: still open, or ended because its machine was lost. */
  readonly owed: (thread: Thread) => Effect.Effect<boolean>;
  /** Asks the moved thread to go on. A message in its queue opens it instead. */
  readonly send: (threadId: ThreadId) => Effect.Effect<void>;
}

export const makeLostContinuation = (
  config: Pick<ServerConfigShape, "continueCutTurns">,
  store: Pick<
    ThreadStoreShape,
    "getSettings" | "getThread" | "lastTurn" | "listQueue" | "updateThread"
  >,
  runtimes: Pick<ThreadRuntimesShape, "continuationBudget" | "cutAtBoot" | "sendNotice">,
): LostContinuation => ({
  owed: (thread) =>
    Effect.gen(function* () {
      if (!continuesCutTurns(config, yield* store.getSettings)) return false;
      if ((thread.machineIncident ?? thread.lastError?.machineLost) !== undefined) return true;
      const last = yield* store.lastTurn(thread.id);
      return last !== undefined && last.endedAt === undefined;
    }),
  send: (threadId) =>
    Effect.gen(function* () {
      if ((yield* store.listQueue(threadId)).length > 0) return;
      if (!(yield* takeBootContinuation(runtimes, threadId, true))) return;
      const input = { text: LOST_MACHINE_CONTINUATION, author: "server" } as const;
      if (yield* resumeAfterMachineLost(store, runtimes, threadId, input.text)) return;
      yield* runtimes.sendNotice(threadId, MACHINE_LOST_KEY, input);
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("couldn't continue a thread whose machine was lost").pipe(
          Effect.annotateLogs({ threadId, error: error.message }),
        ),
      ),
    ),
});
