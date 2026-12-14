import type { LockWait, ResourceLock, ThreadId } from "@gram/contracts";

type Request = NonNullable<ResourceLock["queue"]>[number];

const MAX_BYPASSES = 5;

/** Never preempt a holder or overtake a waiter after five releases. Ties keep arrival order. */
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
  if (holders.includes(threadId)) {
    if (!lock.pending?.some((grant) => grant.threadId === threadId)) return lock;
    return { ...lock, pending: lock.pending.filter((grant) => grant.threadId !== threadId) };
  }
  if (queue.some((q) => q.threadId === threadId)) return lock;
  if (holders.length < size) return { ...lock, capacity: size, holders: [...holders, threadId] };
  const insert =
    1 +
    queue.findLastIndex(
      (item) =>
        item.priority >= request.priority ||
        lock.releases - (item.queuedAtRelease ?? 0) >= MAX_BYPASSES,
    );
  return {
    ...lock,
    queue: queue.toSpliced(insert, 0, { ...request, queuedAtRelease: lock.releases }),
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
    grants.push(next);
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

/** Only an undelivered grant can pass to a sibling. Keep the original waiter's place and age. */
export const deferGrant = (
  lock: ResourceLock,
  grantId: string,
  nextId: string,
  requeueId: string,
): ResourceLock => {
  const grant = lock.pending?.find((item) => item.id === grantId);
  const next = lock.queue?.find((item) => item.id === nextId);
  if (!grant || !next) return lock;
  return {
    ...lock,
    holders: lock.holders.map((id) => (id === grant.threadId ? next.threadId : id)),
    pending: (lock.pending ?? []).map((item) => (item.id === grantId ? next : item)),
    queue: [
      { ...grant, id: requeueId, priority: grant.priority ?? 0 },
      ...(lock.queue ?? []).filter((q) => q.id !== nextId),
    ],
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
