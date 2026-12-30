import { DreamId, type QueueItemId, type Thread } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";

/**
 * The id the message this fiber sends gets if the thread queues it, or keeps it until its session
 * is open, so that its sender knows it in the turn that takes it later, or can take it back
 * (`ThreadRuntimes.withdrawUnsent`). Left out, the queue makes one up.
 */
export const QueuedAs = Context.Reference<QueueItemId | undefined>("@gram/server/QueuedAs", {
  defaultValue: () => undefined,
});

/**
 * What `thread`'s saved queue still sends once this server reads it: a memory update's own prompt,
 * saved under the update's id, goes with the update. One that ended before its prompt was taken
 * back (the server stopped between the two) is never sent; what a person wrote always is.
 */
export const stillToSend = (
  store: Pick<ThreadStoreShape, "getDream" | "listQueue" | "putQueue">,
  thread: Pick<Thread, "id" | "role">,
) =>
  Effect.gen(function* () {
    const queued = yield* store.listQueue(thread.id);
    if (thread.role !== "dream") return queued;
    const kept = yield* Effect.filter(queued, (item) =>
      store.getDream(DreamId.make(item.id)).pipe(
        Effect.map((dream) => dream.status === "running"),
        Effect.orElseSucceed(() => true),
      ),
    );
    if (kept.length !== queued.length) yield* store.putQueue(thread.id, kept);
    return kept;
  });
