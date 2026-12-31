import type { ServerEvent, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";

/** Counts the messages waiting in each thread's queue; a thread left out has none. */
export type QueuedCounts = Effect.Effect<ReadonlyMap<string, number>>;

/** What the sink says of threads' queues: how many messages wait, and only when that changes. */
export const makeQueueCounts = (read: QueuedCounts | undefined) => {
  const queued = new Map<string, number>();
  const note = (threadId: string, count: number) =>
    count === 0 ? queued.delete(threadId) : queued.set(threadId, count);
  return {
    /** A thread's `queued` in `sink.started`: nothing where the queues can't be read. */
    opening: Effect.gen(function* () {
      const counts = read === undefined ? undefined : yield* read;
      queued.clear();
      for (const [id, count] of counts ?? []) note(id, count);
      return (threadId: ThreadId): Record<string, unknown> =>
        counts === undefined ? {} : { queued: counts.get(threadId) ?? 0 };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("event sink: queues could not be read", cause).pipe(
          Effect.as((_threadId: ThreadId): Record<string, unknown> => ({})),
        ),
      ),
    ),
    changed: (
      { threadId, queue }: Extract<ServerEvent, { type: "thread.queue" }>,
      scope: { readonly threadId: ThreadId; readonly workspaceId?: string },
    ) => {
      if (queue.length === (queued.get(threadId) ?? 0)) return [];
      note(threadId, queue.length);
      return [
        { type: "thread.queue" as const, ...scope, data: { id: threadId, queued: queue.length } },
      ];
    },
    removed: (threadId: ThreadId) => void queued.delete(threadId),
  };
};

/** What the sink says of agents' background work: how many tasks run, only when that changes. */
export const makeBackgroundCounts = () => {
  const running = new Map<string, number>();
  return {
    opening: (threadId: ThreadId) => ({ background: running.get(threadId) ?? 0 }),
    changed: (
      { threadId, tasks }: Extract<ServerEvent, { type: "thread.background" }>,
      scope: { readonly threadId: ThreadId; readonly workspaceId?: string },
    ) => {
      if (tasks.length === (running.get(threadId) ?? 0)) return [];
      running.set(threadId, tasks.length);
      const data = { id: threadId, running: tasks.length };
      return [{ type: "thread.background" as const, ...scope, data }];
    },
    removed: (threadId: ThreadId) => void running.delete(threadId),
  };
};
