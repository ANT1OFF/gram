import {
  sessionHostOf,
  type HostId,
  type Thread,
  type ThreadId,
  type TurnEndReason,
  type TurnId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { ServerConfigShape } from "../config.ts";
import type { EventSinkShape } from "../embedding/event-sink.ts";
import { continuesCutTurns, leftToItsPeople } from "../orchestration/service/cut-threads.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { takeBootContinuation } from "../runtime/continuation-budget.ts";
import { MACHINE_LOST_KEY, resumeAfterMachineLost } from "../runtime/machine-lost.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { MovedWork } from "./move-repositories.ts";

/**
 * What a thread moved off a machine that is gone for good is sent to pick up the turn it lost
 * there. Its session on the new machine is a new one, given the recent turns, and its folder is
 * made again from the profile, so nothing it had written is there.
 */
export const LOST_MACHINE_CONTINUATION =
  "Note: the machine this thread ran on is gone, and your last turn was cut off. You are on a new machine: your folder was made again, so files you had written there and anything you had running are gone. A call the loss cut off may have gone through all the same. Before you repeat anything that reaches outside your working folder (a push, a pull request, a comment, a message, an email, a payment, any call that changes something in another service), look whether it already happened, and don't do it twice. If you can't tell whether it happened, don't repeat it: say so in your answer. If you were waiting for an approval or an answer, it is gone: ask again. Then continue where you left off.";

/** As `LOST_MACHINE_CONTINUATION`, to a thread whose repositories came back with their saved work. */
export const LOST_MACHINE_SAVED_CONTINUATION =
  "Note: the machine this thread ran on is gone, and your last turn was cut off. You are on a new machine: your repository folders were put back as they were last saved, which can be a few minutes before the loss, so your latest edits may be missing. Look at git status and git log first. Files outside those folders and ignored files, installed dependencies among them, are gone, and so is anything you had running. A call the loss cut off may have gone through all the same. Before you repeat anything that reaches outside your working folder (a push, a pull request, a comment, a message, an email, a payment, any call that changes something in another service), look whether it already happened, and don't do it twice. If you can't tell whether it happened, don't repeat it: say so in your answer. If you were waiting for an approval or an answer, it is gone: ask again. Then continue where you left off.";

const TURN_WAS_CUT = "your last turn was cut off";
const GO_ON = "Then continue where you left off.";

/** The note `text` for a thread whose turn had ended, with work still running in the background. */
export const forBackgroundWork = (text: string): string =>
  text
    .replace(TURN_WAS_CUT, "work you had left running in the background stopped with it")
    .replace(
      GO_ON,
      "If that work was not finished, look how far it got and start it again. If you had nothing left to do, say so in a line.",
    );

/** Carries on the turn a machine gone for good took with it, once its thread has moved. */
export interface LostContinuation {
  /**
   * Whether the thread's lost turn is to be carried on: one still open, or ended within `LOST_KEEP_MS`
   * because its machine was lost, or whose background work went with the machine, and not left to its people (`leftToItsPeople`). Tells the event
   * sink of the cut turn either way, and owes nothing its receiver has not confirmed.
   */
  readonly owed: (thread: Thread) => Effect.Effect<boolean>;
  /**
   * Asks the moved thread to go on, told whether its folders hold its `saved` work. A message in
   * its queue opens it instead. `words`: said in place of the above, by the platform that moved it.
   */
  readonly send: (
    threadId: ThreadId,
    work?: MovedWork,
    words?: string,
    cut?: { turnId: TurnId; hostId: HostId; background?: true; current?: () => boolean },
  ) => Effect.Effect<void | false>;
}

/**
 * How long after its machine was lost a thread's turn is still carried on, by a move that asks for
 * it. A new machine can take hours to be had, so this is longer than a cut at a boot is kept.
 */
export const LOST_KEEP_MS = 3 * 60 * 60_000;

const LOST_HEARD_WITHIN = Duration.seconds(20);

export const endedBeforeTheLoss = (reason: TurnEndReason | undefined): boolean =>
  reason === "completed" || reason === "maxTurns";

const lostRecently = (thread: Thread, now: number): boolean => {
  const lost = thread.machineIncident ?? thread.lastError?.machineLost;
  const at = lost?.at ?? (lost === undefined ? undefined : thread.lastError?.at);
  return at !== undefined && now - at < LOST_KEEP_MS;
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
  runtimes: Pick<ThreadRuntimesShape, "continuationBudget" | "cutAtBoot" | "sendNotice"> &
    Partial<Pick<ThreadRuntimesShape, "workingAfterTurn">>,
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
          (yield* runtimes.workingAfterTurn ?? Effect.succeed([])).includes(thread.id) ||
          ((!endedBeforeTheLoss(last.reason) || thread.machineIncident?.background === true) &&
            lostRecently(thread, yield* Clock.currentTimeMillis));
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
    send: (threadId, work, words, cut) =>
      Effect.gen(function* () {
        endedByAFailedMove.delete(threadId);
        if (cut !== undefined) {
          const thread = yield* store.getThread(threadId);
          if (
            !continuesCutTurns(config, yield* store.getSettings) ||
            (yield* leftToItsPeople(store, thread))
          )
            return;
          const last = yield* store.lastTurn(threadId);
          if (last?.id !== cut.turnId) return;
          if (cut.background !== true && endedBeforeTheLoss(last.reason)) return;
          if (sessionHostOf(thread) !== cut.hostId || cut.current?.() === false) return;
        }
        if ((yield* store.listQueue(threadId)).length > 0) return;
        if (!(yield* takeBootContinuation(runtimes, threadId, true))) return;
        const note = work === "saved" ? LOST_MACHINE_SAVED_CONTINUATION : LOST_MACHINE_CONTINUATION;
        const text = words ?? (cut?.background === true ? forBackgroundWork(note) : note);
        const input = { text, author: "server", wordsFrom: [] } as const;
        if (yield* resumeAfterMachineLost(store, runtimes, threadId, input.text)) return;
        yield* runtimes.sendNotice(threadId, MACHINE_LOST_KEY, input);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("couldn't continue a thread whose machine was lost").pipe(
            Effect.annotateLogs({ threadId, error: error.message }),
            Effect.as(false as const),
          ),
        ),
      ),
  };
};
