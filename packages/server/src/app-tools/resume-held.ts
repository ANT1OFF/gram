import type { Thread } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { LIMIT_EARLY_GAP_MS } from "../runtime/limit-wait.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";

const utc = (at: number, seconds = false) =>
  `${new Date(at).toISOString().slice(11, seconds ? 19 : 16)}Z`;

/**
 * `restart_session` on another thread held at a usage limit (a cancelled wait stays the user's):
 * it tries its turn once in a fresh session, in batches as a reset's resume goes
 * (`tryLimitWait`), and not again within `LIMIT_EARLY_GAP_MS` of a try the agent refused.
 * Undefined when nothing holds it, so the session restarts as usual.
 */
export const resumeHeld = (
  runtimes: Pick<ThreadRuntimesShape, "tryLimitWait">,
  thread: Pick<Thread, "id" | "limitWait">,
) =>
  Effect.gen(function* () {
    const wait = thread.limitWait;
    if (wait === undefined || wait.cancelled === true) return undefined;
    const now = yield* Clock.currentTimeMillis;
    if (wait.refused !== undefined && now - wait.refused < LIMIT_EARLY_GAP_MS)
      return {
        threadId: thread.id,
        outcome: "held" as const,
        note: `A resume at ${utc(wait.refused)} was refused again, so it still holds; it can try again from ${utc(wait.refused + LIMIT_EARLY_GAP_MS)}, once its login has changed.`,
      };
    const at = (yield* runtimes.tryLimitWait(thread.id)) ?? now;
    return {
      threadId: thread.id,
      outcome: "resumed" as const,
      note: `It was held at a usage limit: it tries its turn once ${at > now ? `at ${utc(at, true)}, after the others you resumed` : "now"}, in a fresh session. If the agent refuses it again, it holds until the reset the refusal names, and list_workers says the try was refused.`,
    };
  });
