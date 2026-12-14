import type { LockWait, ResourceLock, ThreadId } from "@gram/contracts";

type Request = NonNullable<ResourceLock["queue"]>[number];

/** Never displace a holder. Stable ordering keeps equal priorities in arrival order. */
export const acquire = (
  lock: ResourceLock,
  request: Request,
  capacity?: number,
): ResourceLock | string => {
  const { holders, queue = [] } = lock;
  const busy = holders.length > 0 || queue.length > 0;
  const size = capacity ?? lock.capacity ?? 1;
  if (busy && size !== (lock.capacity ?? 1))
    return "This resource already has a different capacity.";
  const { threadId } = request;
  if (holders.includes(threadId) || queue.some((q) => q.threadId === threadId)) return lock;
  if (holders.length < size) return { ...lock, capacity: size, holders: [...holders, threadId] };
  return {
    ...lock,
    queue: [...queue, request].toSorted((a, b) => b.priority - a.priority),
  };
};

/** Releasing and handing off a permit are one stored change, even with no visible vacancy. */
export const release = (lock: ResourceLock, id: ThreadId): ResourceLock => {
  const { holders, queue = [], pending = [], bindings = [] } = lock;
  if (!holders.includes(id)) {
    if (!queue.some((q) => q.threadId === id)) return lock;
    return { ...lock, queue: queue.filter((q) => q.threadId !== id) };
  }
  const next = queue[0];
  const kept = holders.filter((holder) => holder !== id);
  const grants = pending.filter((grant) => grant.threadId !== id);
  if (next) {
    kept.push(next.threadId);
    grants.push({ threadId: next.threadId, id: next.id });
  }
  return {
    ...lock,
    releases: lock.releases + 1,
    holders: kept,
    pending: grants,
    bindings: bindings.filter((binding) => binding.threadId !== id),
    queue: queue.slice(1),
  };
};

export const queuePositions = (locks: readonly ResourceLock[]) => {
  const waits = new Map<ThreadId, LockWait[]>();
  for (const lock of locks) {
    let behind = lock.holders[0];
    for (const { threadId } of lock.queue ?? []) {
      if (behind) {
        const entries = waits.get(threadId) ?? [];
        entries.push({ name: lock.name, behind });
        waits.set(threadId, entries);
      }
      behind = threadId;
    }
  }
  return waits;
};
