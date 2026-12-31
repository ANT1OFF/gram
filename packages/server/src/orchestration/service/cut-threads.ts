import {
  continueAfterRestart,
  embeddingOn,
  type Settings,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { ServerConfigShape } from "../../config.ts";
import { takeBootContinuation } from "../../runtime/continuation-budget.ts";
import type { ThreadStoreShape } from "../../persistence/thread-store.ts";
import { continueCutThread } from "../cut-outward.ts";
import { decodeOutbox } from "../outbox.ts";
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

/** Whether a person stopped the thread's last turn: a cut before the stop took doesn't undo it. */
export const stoppedByPerson = (
  store: Pick<ThreadStoreShape, "lastTurn" | "wakeStopOf">,
  threadId: ThreadId,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const stop = yield* store.wakeStopOf(threadId);
    return stop !== undefined && (yield* store.lastTurn(threadId))?.id === stop;
  });

/**
 * Whether a cut turn of `thread` is left for its people: one they stopped; a thread that is
 * archived, done, waiting for a limit or a machine, sent elsewhere or being switched to another
 * session; and, in a workspace, one that is paused, whose orchestrator is being handed off, or
 * whose worker's orchestrator is gone.
 */
export const leftToItsPeople = (
  store: Pick<
    ThreadStoreShape,
    "getOutbox" | "getThread" | "lastTurn" | "listWorkspaces" | "wakeStopOf"
  >,
  thread: Thread,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (
      thread.parked ||
      thread.completedAt !== undefined ||
      thread.limitWait !== undefined ||
      thread.awaitingMachine !== undefined ||
      thread.sentTo !== undefined ||
      thread.sessionSwitch !== undefined
    )
      return true;
    if (yield* stoppedByPerson(store, thread.id)) return true;
    const workspaces = yield* store.listWorkspaces;
    const led = workspaces.find((each) => each.workspace.orchestratorThreadId === thread.id);
    if (led !== undefined)
      return (
        led.paused !== undefined ||
        decodeOutbox(yield* store.getOutbox(led.workspace.id)).handoff !== undefined
      );
    if (thread.workspaceId === undefined && thread.spawnedBy === undefined) return false;
    const holder = thread.spawnedBy?.threadId;
    const state = workspaces.find((each) => each.workspace.orchestratorThreadId === holder);
    return (
      holder === undefined ||
      state === undefined ||
      state.paused !== undefined ||
      (yield* store.getThread(holder).pipe(Effect.option))._tag === "None"
    );
  });

/** How long boot waits for the event sink's receiver to confirm the cut turns. */
export const CUT_HEARD_WITHIN = Duration.seconds(60);

/**
 * Tells the event sink of each turn the restart cut off, before anything carries one on. Where the
 * deployment has them carried on, waits for the receiver to have heard, and answers whether it
 * did: it may hold back what such a turn had already sent, so unheard, no turn goes on.
 */
export const tellCut = (
  { runtimes, eventSink }: Pick<OrchestrationKit, "runtimes" | "eventSink">,
  carriesOn: boolean,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (eventSink === undefined) return true;
    const cuts = runtimes.cutAtBoot.map(({ threadId, id, startedAt }) => ({
      threadId,
      turnId: id,
      startedAt,
    }));
    const heard = yield* eventSink.turnsCut(cuts, carriesOn ? CUT_HEARD_WITHIN : Duration.zero);
    if (heard || !carriesOn) return true;
    yield* Effect.logWarning(
      "the event sink's receiver did not confirm the turns the restart cut off; none is carried on",
    ).pipe(Effect.annotateLogs({ turns: cuts.length }));
    return false;
  });

/**
 * Asks each thread the restart cut off mid-turn that is no workspace's worker (those are
 * `noteRestart`'s) to go on where it left off: a thread of its own, or an orchestrator. One that
 * waited on a card the restart dropped goes on too, and asks again. Not asked: one whose card
 * outlived the restart, which waits for its answer (`runtime/kept-cards.ts`); one left to its people (`leftToItsPeople`); one with a message queued, which opens it anyway; and one
 * `takeBootContinuation` refuses.
 */
export const continueCutThreads = (
  kit: Pick<OrchestrationKit, "store" | "runtimes" | "publisher" | "workerWorkspaces">,
  threads: ReadonlyArray<Thread>,
  cutOff: ReadonlySet<ThreadId>,
) =>
  Effect.gen(function* () {
    const { store, runtimes, publisher, workerWorkspaces } = kit;
    let continued = 0;
    for (const thread of threads) {
      if (!cutOff.has(thread.id) || workerWorkspaces.has(thread.id)) continue;
      if (yield* leftToItsPeople(store, thread)) continue;
      if ((yield* store.listQueue(thread.id)).length > 0) continue;
      if ((yield* store.listRequests(thread.id)).length > 0) continue;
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
 * sent all it will, or that it waits, where its card outlived the restart: no window shows such a thread at work, but a receiver keeps the last status it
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
        const [card] = yield* store.listRequests(threadId);
        if (card !== undefined)
          return yield* hub.publish({
            type: "thread.status",
            threadId,
            status: card.kind === "question" ? "needsInput" : "needsApproval",
          });
        yield* hub.publishOwn({ type: "turn.leftCut", threadId });
      }).pipe(Effect.ignore),
    { discard: true },
  );
