import { embeddingOn, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ServerConfigShape } from "../config.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";

/** What `notify_user` answers when its notification is dropped, so the agent doesn't retry it. */
export const ASKED_ALREADY =
  "Not sent: the people a worker's card waits on are told of it by the ask the hosting platform holds.";

/**
 * Whether a `notify_user` of `kind` from `threadId` only repeats what an ask tells already, and is
 * dropped: the sink's receiver notifies people of each ask itself (`asksNotifyPeople`), the sink
 * is on, the thread is an orchestrator, the notification says it needs the user, and a thread of
 * its workspace has a card open. Any other notification goes as before.
 */
export const notifyRepeatsAsk = (
  config: Pick<ServerConfigShape, "asksNotifyPeople" | "eventSink"> | undefined,
  store: Pick<ThreadStoreShape, "getThread" | "listThreads" | "listRequests" | "getSettings">,
  threadId: ThreadId,
  kind: string,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    if (config?.asksNotifyPeople !== true || config.eventSink === undefined) return false;
    if (kind !== "needsInput") return false;
    if (!embeddingOn(yield* store.getSettings)) return false;
    const thread = yield* store.getThread(threadId);
    if (thread.role !== "orchestrator" || thread.workspaceId === undefined) return false;
    const workers = (yield* store.listThreads).filter(
      (each) => each.workspaceId === thread.workspaceId && each.id !== thread.id,
    );
    for (const worker of workers) {
      if ((yield* store.listRequests(worker.id)).length > 0) return true;
    }
    return false;
  }).pipe(Effect.orElseSucceed(() => false));
