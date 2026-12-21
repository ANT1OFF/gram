import { isSteerUnconfirmed, type SteerUnconfirmed } from "@gram/agents";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadWaitsShape } from "../waits/service.ts";
import type { Runtime } from "./runtime-state.ts";

/**
 * Whether a session's `steer` landed: `true` taken; `false` refused, so the caller may deliver it
 * later; `SteerUnconfirmed` when the agent may or may not have it, so the caller must never send
 * it again.
 */
export const steerLanded = (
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
