import { InvalidState, type ThreadId, type UserInput } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";

/** How `steerOrSend` delivered: into the running turn, behind it, or as a turn of its own. */
export type SteerOrSendResult = "steered" | "queued" | "sent";

/**
 * Steers `input` into the thread's turn while it is `running` on an agent that takes mid-turn
 * input. Anything else goes through `fallback` (by default `send`): a thread at rest starts a turn,
 * and a turn waiting on the user's approval or answer, one starting up, or one that ended before
 * the steer landed, gets it queued. A steer the agent refused recorded nothing, so the fallback
 * never delivers it twice. One the agent may or may not have taken (`SteerUnconfirmed`) fails as
 * `InvalidState` and is never sent again.
 */
export const steerOrSend = <E = never>(
  runtimes: Pick<ThreadRuntimesShape, "summaryOf" | "steer" | "send">,
  threadId: ThreadId,
  input: UserInput,
  fallback?: Effect.Effect<{ readonly queued: boolean }, E>,
) =>
  Effect.gen(function* () {
    const summary = yield* runtimes.summaryOf(threadId);
    const steered =
      summary?.capabilities?.steer === true &&
      summary.status === "running" &&
      (yield* runtimes.steer(threadId, input).pipe(
        Effect.as(true),
        Effect.catchTag("InvalidState", () => Effect.succeed(false)),
        Effect.catchTag("SteerUnconfirmed", (unconfirmed) =>
          Effect.fail(new InvalidState({ message: unconfirmed.message, threadId })),
        ),
      ));
    if (steered) return "steered";
    const { queued } = yield* fallback ?? runtimes.send(threadId, input);
    return queued ? "queued" : "sent";
  });
