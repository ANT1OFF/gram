import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { locked, type Runtime } from "./runtime-state.ts";
import type { SideChatsShape } from "./side-chats.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";

/** Whether a background task or subagent of the thread is still at work, in a turn or after it. */
export const inBackground = (rt: Runtime) =>
  rt.background.length > 0 || rt.activity.subagentsRunning;

/** The `ThreadRuntimes` reads of which threads have work under way. */
export const makeWorkingThreads = (
  runtimes: ReadonlyMap<ThreadId, Runtime>,
  sideChats: Pick<SideChatsShape, "answering">,
): Pick<ThreadRuntimesShape, "working" | "workingAfterTurn"> => ({
  workingAfterTurn: Effect.sync(() =>
    [...runtimes.values()].filter(inBackground).map((rt) => rt.threadId),
  ),
  working: Effect.gen(function* () {
    const working = new Set(sideChats.answering());
    for (const rt of runtimes.values()) {
      const busy = yield* locked(
        rt,
        Effect.sync(() => rt.status === "starting" || rt.turn !== undefined || inBackground(rt)),
      );
      if (busy) working.add(rt.threadId);
    }
    return [...working];
  }),
});
