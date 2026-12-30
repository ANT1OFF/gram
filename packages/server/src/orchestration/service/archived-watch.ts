import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { OrchestrationKit } from "./kit.ts";
import { makeObservers as observersOf, type ObserversDeps } from "./observers.ts";

/**
 * The service's observers, which also wake the orchestrator when an archived worker of its starts to
 * run, once until it rests, or asks something: an archived thread's asks are on no other list.
 */
export const makeObservers = (kit: OrchestrationKit, deps: ObserversDeps) => {
  const observers = observersOf(kit, deps);
  const running = new Set<ThreadId>();

  const tell = (threadId: ThreadId, what: "runs" | "asks") =>
    Effect.gen(function* () {
      const workspaceId = kit.workerWorkspaces.get(threadId);
      if (workspaceId === undefined) return;
      const thread = yield* kit.findThread(threadId);
      if (thread?.parked !== true) return;
      if (what === "runs") {
        if (running.has(threadId)) return;
        running.add(threadId);
      }
      const event = { type: "archivedAtWork", worker: thread.title, what } as const;
      yield* deps.wakeFor(workspaceId, event, thread);
    });

  const onTurnStart = (thread: Thread) =>
    Effect.andThen(observers.onTurnStart(thread), tell(thread.id, "runs"));
  const onRequest: typeof observers.onRequest = (threadId, ...request) =>
    Effect.andThen(observers.onRequest(threadId, ...request), tell(threadId, "asks"));
  const onTurnEnd: typeof observers.onTurnEnd = (thread, end) =>
    Effect.suspend(() => {
      if (end.queueEmpty) running.delete(thread.id);
      return observers.onTurnEnd(thread, end);
    });
  const onRemoved = (threadId: ThreadId) =>
    Effect.suspend(() => {
      running.delete(threadId);
      return observers.onRemoved(threadId);
    });
  return { ...observers, onTurnStart, onRequest, onTurnEnd, onRemoved };
};
