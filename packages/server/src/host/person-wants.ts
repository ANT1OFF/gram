import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { OrchestrationShape } from "../orchestration/service/shape.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { StopMarks } from "./stop-marks.ts";

type Marks = Pick<StopMarks, "lookAgain"> | undefined;

/**
 * `runtimes` for a route that takes a person's own acts: whatever they write to a thread, answer in
 * it or start there says first that they want it, so the next resume of its machine looks again for
 * folders the remote had nothing of (`StopMarks.lookAgain`). What Gram or an agent sends goes
 * through the plain `runtimes`: a restart sends many threads what they left queued, and none of
 * that is a person asking.
 */
export const personsRuntimes = (
  runtimes: ThreadRuntimesShape,
  stops: Marks,
): ThreadRuntimesShape => {
  if (stops === undefined) return runtimes;
  const wantedFirst =
    <Rest extends ReadonlyArray<unknown>, A, E, R>(
      act: (threadId: ThreadId, ...rest: Rest) => Effect.Effect<A, E, R>,
    ) =>
    (threadId: ThreadId, ...rest: Rest) =>
      Effect.suspend(() => {
        stops.lookAgain(threadId);
        return act(threadId, ...rest);
      });
  return {
    ...runtimes,
    send: wantedFirst(runtimes.send),
    sendOrJoin: wantedFirst(runtimes.sendOrJoin),
    sendNotice: wantedFirst(runtimes.sendNotice),
    steer: wantedFirst(runtimes.steer),
    steerQueued: wantedFirst(runtimes.steerQueued),
    editQueued: wantedFirst(runtimes.editQueued),
    respond: wantedFirst(runtimes.respond),
    respondMany: (answers) =>
      Effect.suspend(() => {
        for (const { threadId } of answers) stops.lookAgain(threadId);
        return runtimes.respondMany(answers);
      }),
    startSession: wantedFirst(runtimes.startSession),
    restartSession: wantedFirst(runtimes.restartSession),
    startFreshOn: wantedFirst(runtimes.startFreshOn),
    sideChats: { ...runtimes.sideChats, ask: wantedFirst(runtimes.sideChats.ask) },
  };
};

/** Takes a person's answer to a worker's question, and says its thread is wanted. */
export const personAnswers =
  (orchestration: Pick<OrchestrationShape, "answerQuestionAsUser">, stops: Marks) =>
  (...asked: Parameters<OrchestrationShape["answerQuestionAsUser"]>) =>
    Effect.tap(orchestration.answerQuestionAsUser(...asked), ({ threadId }) =>
      Effect.sync(() => stops?.lookAgain(threadId)),
    );
