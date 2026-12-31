import { type Checkout, InvalidState, type ThreadId, type ThreadStatus } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { MessageQueue } from "./message-queue.ts";
import { BACKGROUND_WORK, type GetRuntime, locked } from "./runtime-state.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";
import { placedAt } from "./unsent-queue.ts";

const RELOCATABLE: ReadonlySet<ThreadStatus> = new Set(["cold", "idle", "error", "starting"]);

const MOVED_MEANWHILE = "the thread was placed elsewhere meanwhile";

interface RelocateDeps {
  readonly store: ThreadStoreShape;
  readonly sessions: FiberMap.FiberMap<ThreadId>;
  readonly getRuntime: GetRuntime;
  readonly stopSession: TurnLifecycle["stopSession"];
  readonly finishTurn: TurnLifecycle["finishTurn"];
  readonly pumpDeliveries: MessageQueue["pumpDeliveries"];
  readonly drainQueue: MessageQueue["drainQueue"];
  readonly publishUpsert: TurnLifecycle["publishUpsert"];
}

/** `ThreadRuntimes.relocate`. */
export const makeRelocate = ({
  store,
  sessions,
  getRuntime,
  stopSession,
  finishTurn,
  pumpDeliveries,
  drainQueue,
  publishUpsert,
}: RelocateDeps): ThreadRuntimesShape["relocate"] => {
  const sameCheckout = (threadId: ThreadId, from: Checkout) =>
    store.getThread(threadId).pipe(
      Effect.map(
        (thread) =>
          thread.currentCheckout === undefined &&
          thread.checkout.path === from.path &&
          thread.checkout.hostId === from.hostId,
      ),
      Effect.orElseSucceed(() => false),
    );

  return (threadId, plan) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const busy = (message: string) => new InvalidState({ message, threadId, status: rt.status });
      yield* locked(
        rt,
        Effect.gen(function* () {
          if (rt.closing) return yield* busy("the thread is closing");
          if (rt.reserved) return yield* busy("the thread is being worked on");
          if (plan.endWork !== true && (rt.turn !== undefined || !RELOCATABLE.has(rt.status)))
            return yield* busy("the thread is at work");
          if (plan.endWork !== true && (rt.background.length > 0 || rt.activity.subagentsRunning))
            return yield* busy(BACKGROUND_WORK);
          if (rt.status === "ended") return yield* busy("the thread has ended");
          if (!(yield* sameCheckout(threadId, plan.from))) return yield* busy(MOVED_MEANWHILE);
          rt.reserved = true;
        }),
      );
      const release = locked(
        rt,
        Effect.gen(function* () {
          rt.reserved = false;
          yield* pumpDeliveries(rt);
          yield* drainQueue(rt);
        }),
      );
      return yield* Effect.gen(function* () {
        yield* stopSession(rt, "evict");
        if (plan.endWork === true) {
          yield* locked(
            rt,
            rt.turn !== undefined && rt.session === undefined
              ? finishTurn(rt, "interrupted", "sessionExit")
              : Effect.void,
          );
        }
        const checkout = yield* plan.prepare;
        return yield* locked(
          rt,
          Effect.gen(function* () {
            if (
              rt.session !== undefined ||
              FiberMap.hasUnsafe(sessions, threadId) ||
              rt.turn !== undefined ||
              rt.launch !== undefined
            )
              return yield* busy("the thread started work on its old machine meanwhile");
            if (!(yield* sameCheckout(threadId, plan.from))) return yield* busy(MOVED_MEANWHILE);
            const thread = yield* store
              .updateThread(threadId, placedAt(checkout, plan.rewrite))
              .pipe(Effect.mapError(() => busy("the thread is gone")));
            rt.modelHostId = undefined;
            yield* publishUpsert(thread);
            return thread;
          }),
        );
      }).pipe(Effect.ensuring(release));
    });
};
