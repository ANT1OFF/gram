import type { ThreadId, UserInput } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { locked, type Runtime } from "./runtime-state.ts";

/**
 * `ThreadRuntimes.unreadInput`: a thread's queue, after what was steered into its open turn since
 * that turn's last tool result. A thread with no runtime has only its stored queue.
 */
export const unreadInputOf =
  (store: ThreadStoreShape, runtimes: ReadonlyMap<ThreadId, Runtime>) =>
  (threadId: ThreadId): Effect.Effect<ReadonlyArray<UserInput>> => {
    const rt = runtimes.get(threadId);
    if (rt === undefined) {
      return store.listQueue(threadId).pipe(Effect.map((queue) => queue.map((item) => item.input)));
    }
    return locked(
      rt,
      Effect.sync(() => [
        ...(rt.unreadSteers ?? [])
          .filter((steer) => steer.turnId === rt.turn?.id)
          .map((steer) => steer.input),
        ...rt.queue.map((item) => item.input),
      ]),
    );
  };
