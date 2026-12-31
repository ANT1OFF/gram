import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { NotifyObservers } from "./runtime-observer.ts";
import type { Runtime } from "./runtime-state.ts";

export interface ForgetWaitDeps {
  readonly store: Pick<ThreadStoreShape, "getThread">;
  readonly limitTimers: FiberMap.FiberMap<ThreadId>;
  readonly notifyObservers: NotifyObservers;
  /** The threads whose wait is being tried early, which a thread with no wait is none of. */
  readonly tries: ReadonlyArray<Set<ThreadId>>;
}

/** Ends a thread's wait and all it remembers of one, whose turn a rewind took away. */
export const makeForgetWait =
  ({ store, limitTimers, notifyObservers, tries }: ForgetWaitDeps) =>
  (rt: Runtime) =>
    Effect.gen(function* () {
      const wait = rt.limitWait;
      yield* FiberMap.remove(limitTimers, rt.threadId);
      rt.limitWait = undefined;
      rt.resumedFrom = undefined;
      rt.earlyFrom = undefined;
      rt.admitted = false;
      for (const tried of tries) tried.delete(rt.threadId);
      if (wait === undefined || wait.cancelled === true) return;
      const thread = yield* store.getThread(rt.threadId).pipe(Effect.orDie);
      yield* notifyObservers(rt.threadId, "onLimitWait", (observer) =>
        observer.onLimitWait?.(thread, wait, "cancelled"),
      );
    });
