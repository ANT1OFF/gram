import {
  type Checkout,
  type HostId,
  sessionHostOf,
  type Thread,
  type ThreadError,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { MACHINE_REMOVED_UNSENT } from "../host/worker-host.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";

/** `ThreadError.code` of a thread whose machine was removed with messages still queued. */
export const MACHINE_REMOVED_CODE = "machine-removed";

const unsentError = (text: string, at: number): ThreadError => ({
  kind: "unknown",
  retryable: false,
  code: MACHINE_REMOVED_CODE,
  text,
  at,
});

/** The thread once its queue goes out after all: it was moved, or somebody sent to it again. */
export const withoutUnsentError = (thread: Thread): Thread => {
  if (thread.lastError?.code !== MACHINE_REMOVED_CODE) return thread;
  const { lastError: _, ...rest } = thread;
  return rest;
};

/** The thread as a move leaves it: at `checkout`, on no other for now and waiting for none. */
export const placedAt =
  (checkout: Checkout, rewrite: ((thread: Thread) => Thread) | undefined) =>
  ({ currentCheckout: _current, awaitingMachine: _awaited, ...thread }: Thread): Thread =>
    withoutUnsentError({ ...(rewrite?.({ ...thread, checkout }) ?? thread), checkout });

interface UnsentDeps {
  readonly store: Pick<ThreadStoreShape, "listQueue" | "listThreads" | "updateThread">;
  readonly publishUpsert: (thread: Thread) => Effect.Effect<void>;
}

/** Takes the error off a thread, as just read, that is sent to again. */
export const clearUnsent = ({ publishUpsert, store }: UnsentDeps, thread: Thread) =>
  thread.lastError?.code === MACHINE_REMOVED_CODE
    ? Effect.flatMap(store.updateThread(thread.id, withoutUnsentError), publishUpsert)
    : Effect.void;

/** Says on a thread, once, that what is queued there wasn't delivered. */
export const leaveUnsent = ({ publishUpsert, store }: UnsentDeps, thread: Thread) =>
  Effect.gen(function* () {
    if (thread.lastError?.code === MACHINE_REMOVED_CODE) return;
    const lastError = unsentError(MACHINE_REMOVED_UNSENT, yield* Clock.currentTimeMillis);
    yield* publishUpsert(yield* store.updateThread(thread.id, (t) => ({ ...t, lastError })));
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("couldn't say that a thread's queue wasn't delivered").pipe(
        Effect.annotateLogs({ threadId: thread.id, cause: Cause.pretty(cause) }),
      ),
    ),
  );

/** `leaveUnsent` for every thread with a queue on a machine that was removed for good. */
export const leaveUnsentOn = (
  deps: UnsentDeps & { readonly paired: (id: HostId) => boolean },
  hostId: HostId,
) =>
  Effect.gen(function* () {
    if (deps.paired(hostId)) return;
    for (const thread of yield* deps.store.listThreads) {
      if (thread.parked || thread.awaitingMachine !== undefined) continue;
      if (sessionHostOf(thread) !== hostId) continue;
      if ((yield* deps.store.listQueue(thread.id)).length === 0) continue;
      yield* leaveUnsent(deps, thread);
    }
  });
