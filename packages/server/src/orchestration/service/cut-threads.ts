import {
  continueAfterRestart,
  embeddingOn,
  type Settings,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ServerConfigShape } from "../../config.ts";
import { takeBootContinuation } from "../../runtime/continuation-budget.ts";
import { continueCutThread } from "../cut-outward.ts";
import type { OrchestrationKit } from "./kit.ts";

/** Whether this deployment has every turn a restart cut carried on (`GRAM_CONTINUE_CUT_TURNS`). */
export const continuesCutTurns = (
  config: Pick<ServerConfigShape, "continueCutTurns">,
  settings: Settings,
): boolean => config.continueCutTurns === true && embeddingOn(settings);

/** Whether cut workers are asked to go on: the saved choice, else what the deployment says. */
export const continuesCutWorkers = (
  config: Pick<ServerConfigShape, "continueCutTurns">,
  settings: Settings,
): boolean =>
  settings.workspaces?.continueAfterRestart === undefined
    ? continuesCutTurns(config, settings)
    : continueAfterRestart(settings);

/**
 * Asks each thread the restart cut off mid-turn that is no workspace's worker (those are
 * `noteRestart`'s) to go on where it left off: a thread of its own, or an orchestrator. One that
 * waited on a card goes on too, and asks again: the restart dropped the card. Left for its people: one that is archived, done, waiting for a limit, a machine or an account, being handed
 * off, or in a paused workspace; one with a message queued, which opens it anyway; and one
 * `takeBootContinuation` refuses.
 */
export const continueCutThreads = (
  kit: Pick<
    OrchestrationKit,
    "store" | "runtimes" | "publisher" | "orchestrators" | "workerWorkspaces" | "readOutbox"
  >,
  threads: ReadonlyArray<Thread>,
  cutOff: ReadonlySet<ThreadId>,
) =>
  Effect.gen(function* () {
    const { store, runtimes, publisher, orchestrators, workerWorkspaces, readOutbox } = kit;
    const workspaces = yield* store.listWorkspaces;
    let continued = 0;
    for (const thread of threads) {
      if (!cutOff.has(thread.id) || workerWorkspaces.has(thread.id)) continue;
      if (
        thread.parked ||
        thread.completedAt !== undefined ||
        thread.limitWait !== undefined ||
        thread.awaitingMachine !== undefined ||
        thread.sentTo !== undefined ||
        thread.sessionSwitch !== undefined
      )
        continue;
      const led = orchestrators.get(thread.id);
      if (led !== undefined) {
        const state = workspaces.find((each) => each.workspace.id === led);
        if (state === undefined || state.paused !== undefined) continue;
        if ((yield* readOutbox(led)).handoff !== undefined) continue;
      }
      if ((yield* store.listQueue(thread.id)).length > 0) continue;
      if (!(yield* takeBootContinuation(runtimes, thread.id, true))) continue;
      if (yield* continueCutThread(runtimes, publisher.stateFor, thread)) continued += 1;
    }
    if (continued > 0)
      yield* Effect.logInfo("asked the threads the restart cut off to continue").pipe(
        Effect.annotateLogs({ threads: continued }),
      );
  });

/**
 * Tells the event sink of each thread the restart cut off that nothing carries on, once boot has
 * sent all it will: no window shows such a thread at work, but a receiver keeps the last status it
 * was sent, `running`, until it hears another.
 */
export const tellLeftCut = (
  { store, runtimes, hub }: Pick<OrchestrationKit, "store" | "runtimes" | "hub">,
  cutOff: ReadonlySet<ThreadId>,
) =>
  Effect.forEach(
    cutOff,
    (threadId) =>
      Effect.gen(function* () {
        if ((yield* runtimes.status(threadId)) !== "cold") return;
        if ((yield* store.listQueue(threadId)).length > 0) return;
        yield* hub.publishOwn({ type: "turn.leftCut", threadId });
      }).pipe(Effect.ignore),
    { discard: true },
  );
