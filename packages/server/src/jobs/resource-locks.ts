import {
  activeJob,
  AppToolError,
  LockCapacity,
  ResourceName,
  secretValue,
  type LockWait,
  type ResourceLock,
  type Thread,
  type ThreadId,
  type WorkspaceId,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { randomUUID } from "node:crypto";
import { defineAppTool, failed } from "../app-tools/definition.ts";
import { EventHub } from "../events/event-hub.ts";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import { toolAudience } from "../orchestration/rules.ts";
import { pausedFeatureOf } from "../orchestration/service/kit.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { acquire, deferGrant, queuePositions, release } from "./lock-queue.ts";

type Locks = readonly ResourceLock[];
type Change = (locks: Locks, state: WorkspaceState) => Locks | string;
type Grant = NonNullable<ResourceLock["pending"]>[number];

const noticeKey = (workspaceId: WorkspaceId, name: string) =>
  "lock:" + JSON.stringify([workspaceId, name]);

const members = (locks: Locks) =>
  new Set(locks.flatMap((lock) => [...lock.holders, ...(lock.queue ?? []).map((q) => q.threadId)]));

const activeWorker = (thread: Thread) =>
  thread.role === undefined &&
  !thread.parked &&
  !thread.machineIncident &&
  !thread.lastError?.machineLost &&
  !thread.transferredTo &&
  !thread.sentTo &&
  thread.spawnedBy !== undefined;

const eligible = (thread: Thread, state: WorkspaceState) =>
  activeWorker(thread) &&
  thread.completedAt === undefined &&
  thread.workspaceId === state.workspace.id &&
  thread.spawnedBy?.threadId === state.workspace.orchestratorThreadId &&
  toolAudience({ thread, workspace: state.workspace }) === "worker";

const named = (
  locks: Locks,
  name: string,
  change: (lock: ResourceLock) => ResourceLock | string,
) => {
  const lock = locks.find((item) => item.name === name);
  const next = change(lock ?? { name, holders: [], releases: 0 });
  if (typeof next === "string") return next;
  if (next === lock) return locks;
  return lock ? locks.map((item) => (item === lock ? next : item)) : [...locks, next];
};

export const slotError = (lock: ResourceLock | undefined, id: ThreadId) => {
  if (!lock?.holders.includes(id)) return "Acquire this lock before starting the job.";
  if (lock.bindings?.some((item) => item.threadId === id))
    return "A job owns this slot until it ends.";
  return undefined;
};

const request = Schema.Struct({
  name: ResourceName,
  capacity: Schema.optionalKey(LockCapacity),
  priority: Schema.optionalKey(Schema.Int),
});

/** The workspace owns its queues. Thread state only projects who is ahead for activity and display. */
export const makeResourceLocks = Effect.fnUntraced(function* (threads: readonly Thread[]) {
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const hub = yield* EventHub;
  const scope = yield* Effect.scope;
  const serial = makeKeyedLock<WorkspaceId>().withLock;
  const tracked = new Map<ThreadId, { workspaceId: WorkspaceId; jobs: string[] }>();
  const delivering = new Set<string>();

  const deliver = (workspaceId: WorkspaceId, name: string, grant: Grant): Effect.Effect<void> =>
    Effect.gen(function* () {
      const { threadId, id } = grant;
      const attempt = serial(
        workspaceId,
        Effect.gen(function* () {
          const state = yield* store.getWorkspace(workspaceId);
          const lock = state.resourceLocks?.find((item) => item.name === name);
          if (!lock?.pending?.some((item) => item.id === id)) return true;
          const thread = yield* store
            .getThread(threadId)
            .pipe(Effect.orElseSucceed(() => undefined));
          if (!thread || !eligible(thread, state)) {
            yield* edit(workspaceId, "release_lock", (locks) =>
              named(locks, name, (current) => release(current, threadId)),
            );
            return true;
          }
          if (state.paused) return false;
          if (pausedFeatureOf(state, thread) !== undefined) {
            for (const waiter of lock.queue ?? []) {
              const sibling = yield* store
                .getThread(waiter.threadId)
                .pipe(Effect.orElseSucceed(() => undefined));
              if (
                !sibling ||
                !eligible(sibling, state) ||
                pausedFeatureOf(state, sibling) !== undefined
              )
                continue;
              const updated = yield* edit(workspaceId, "acquire_lock", (locks, latest) =>
                latest.paused ||
                pausedFeatureOf(latest, thread) === undefined ||
                pausedFeatureOf(latest, sibling) !== undefined
                  ? locks
                  : named(locks, name, (current) =>
                      deferGrant(current, id, waiter.id, randomUUID()),
                    ),
              );
              return !updated
                .find((item) => item.name === name)
                ?.pending?.some((item) => item.id === id);
            }
            return false;
          }
          const sent = yield* runtimes
            .sendNotice(
              threadId,
              noticeKey(workspaceId, name),
              {
                text:
                  "Gram granted your queued lock " +
                  name +
                  ". You hold a slot now. Pass its name as lock to start_job or call release_lock when finished.",
                wordsFrom: [],
              },
              { steer: false },
            )
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
          if (!sent) {
            yield* runtimes.dropNotices(threadId, (key) => key === noticeKey(workspaceId, name));
            return false;
          }
          yield* store.updateWorkspace(workspaceId, (current) => ({
            ...current,
            resourceLocks: (current.resourceLocks ?? []).map((item) =>
              item.name === name
                ? { ...item, pending: item.pending?.filter((entry) => entry.id !== id) ?? [] }
                : item,
            ),
          }));
          return true;
        }),
      );
      while (!(yield* attempt)) yield* Effect.sleep(5000);
    }).pipe(
      Effect.ignore,
      Effect.ensuring(
        Effect.sync(() => {
          delivering.delete(grant.id);
        }),
      ),
    );

  const project = (
    workspaceId: WorkspaceId,
    before: Locks,
    locks: Locks,
    recover?: Map<ThreadId, readonly LockWait[]>,
  ) =>
    Effect.gen(function* () {
      const prior = recover ?? queuePositions(before);
      const waits = queuePositions(locks);
      for (const id of members(before)) {
        if (tracked.get(id)?.workspaceId === workspaceId) tracked.delete(id);
      }
      for (const id of members(locks)) tracked.set(id, { workspaceId, jobs: [] });
      for (const lock of locks) {
        for (const binding of lock.bindings ?? [])
          tracked.get(binding.threadId)?.jobs.push(binding.jobId);
      }
      for (const lock of before) {
        const next = locks.find((item) => item.name === lock.name);
        if (next === lock) continue;
        for (const id of lock.holders) {
          const released = !next?.holders.includes(id);
          const attached =
            next?.bindings !== lock.bindings &&
            next?.bindings?.some((item) => item.threadId === id);
          if (released || attached)
            yield* runtimes.dropNotices(id, (key) => key === noticeKey(workspaceId, lock.name));
        }
      }
      for (const id of new Set([...prior.keys(), ...waits.keys()])) {
        const next = waits.get(id) ?? [];
        const previous = prior.get(id) ?? [];
        if (
          next.length === previous.length &&
          next.every(
            (wait, i) => wait.name === previous[i]?.name && wait.behind === previous[i]?.behind,
          )
        )
          continue;
        yield* runtimes
          .updateThread(id, (thread) =>
            thread.workspaceId === workspaceId ? { ...thread, lockWaits: next } : thread,
          )
          .pipe(Effect.ignore);
      }
      if (before !== locks) {
        yield* hub.publish({ type: "workspaces.changed" });
        yield* hub.publish({ type: "orchestration.changed", workspaceId });
      }
      for (const lock of locks) {
        for (const grant of lock.pending ?? []) {
          if (delivering.has(grant.id)) continue;
          delivering.add(grant.id);
          yield* Effect.forkIn(Effect.interruptible(deliver(workspaceId, lock.name, grant)), scope);
        }
      }
    });

  const edit = (
    workspaceId: WorkspaceId,
    tool: string,
    change: Change,
    recover?: Map<ThreadId, readonly LockWait[]>,
  ) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        let before: Locks = [];
        let next: Locks | string = [];
        yield* store
          .updateWorkspace(workspaceId, (state) => {
            before = state.resourceLocks ?? [];
            next = change(before, state);
            return typeof next === "string" || next === before
              ? state
              : { ...state, resourceLocks: next };
          })
          .pipe(Effect.mapError(failed(tool)));
        if (typeof next === "string") return yield* new AppToolError({ tool, message: next });
        yield* project(workspaceId, before, next, recover);
        return next;
      }),
    );

  const worker = (
    id: ThreadId,
    input: typeof request.Type,
    action: "acquire_lock" | "release_lock" | "start_job",
    binding?: { workspaceId: WorkspaceId; jobId: string },
  ) =>
    Effect.gen(function* () {
      const { name, priority, capacity } = input;
      const caller = yield* store.getThread(id).pipe(Effect.mapError(failed(action)));
      const workspaceId = binding?.workspaceId ?? caller.workspaceId;
      if (!workspaceId || secretValue(name))
        return yield* new AppToolError({
          tool: action,
          message: "Invalid workspace or resource name.",
        });
      const provisional = { workspaceId, jobs: [] };
      return yield* serial(
        workspaceId,
        Effect.gen(function* () {
          if (action === "acquire_lock" && !tracked.has(id)) tracked.set(id, provisional);
          const thread = yield* store.getThread(id).pipe(Effect.mapError(failed(action)));
          const locks = yield* edit(workspaceId, action, (all, state) => {
            if (!eligible(thread, state))
              return "Only an active worker can use this workspace's locks.";
            if (
              action !== "release_lock" &&
              (state.paused || pausedFeatureOf(state, thread) !== undefined)
            )
              return "The workspace or feature is paused.";
            return named(all, name, (lock) => {
              if (action === "acquire_lock")
                return acquire(
                  lock,
                  { id: randomUUID(), threadId: id, priority: priority ?? 0 },
                  capacity,
                );
              if (binding !== undefined) {
                const { jobId } = binding;
                const error = slotError(lock, id);
                if (error) return error;
                if (!thread.jobs?.some((job) => job.id === jobId && activeJob(job)))
                  return "The job is no longer active.";
                return {
                  ...lock,
                  pending: (lock.pending ?? []).filter((grant) => grant.threadId !== id),
                  bindings: [...(lock.bindings ?? []), { threadId: id, jobId }],
                };
              }
              if (lock.bindings?.some((item) => item.threadId === id))
                return "A job owns this slot until it ends.";
              const next = release(lock, id);
              return next === lock ? "You do not hold or wait for this lock." : next;
            });
          });
          const lock = locks.find((item) => item.name === name)!;
          if (action === "release_lock") return { name, released: true };
          if (lock.holders.includes(id)) {
            if (action === "acquire_lock")
              yield* runtimes.dropNotices(id, (key) => key === noticeKey(workspaceId, name));
            return { name, state: "granted", capacity: lock.capacity ?? 1 };
          }
          return {
            name,
            state: "queued",
            position: (lock.queue ?? []).findIndex((item) => item.threadId === id) + 1,
            message: "End your turn. Gram wakes you when you hold a slot.",
          };
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (tracked.get(id) === provisional) tracked.delete(id);
            }),
          ),
        ),
      );
    });

  const reconcile = (
    workspaceId: WorkspaceId,
    ids: Iterable<ThreadId>,
    recover?: Map<ThreadId, readonly LockWait[]>,
  ) =>
    serial(
      workspaceId,
      Effect.gen(function* () {
        const rows = new Map<ThreadId, Thread | undefined>();
        for (const id of ids)
          rows.set(id, yield* store.getThread(id).pipe(Effect.orElseSucceed(() => undefined)));
        yield* edit(
          workspaceId,
          "release_lock",
          (locks, state) => {
            let changed = false;
            const next = locks.map((lock) => {
              let current = lock;
              for (const [id, thread] of rows) {
                const bound = lock.bindings?.find((binding) => binding.threadId === id);
                if (
                  bound
                    ? thread?.jobs?.some((job) => job.id === bound.jobId && activeJob(job))
                    : thread && eligible(thread, state)
                )
                  continue;
                current = release(current, id);
              }
              if (current !== lock) changed = true;
              return current;
            });
            return changed ? next : locks;
          },
          recover,
        );
      }),
    ).pipe(Effect.ignore);

  const needsReconcile = (thread: Thread) => {
    const owner = tracked.get(thread.id);
    if (!owner) return false;
    return (
      thread.workspaceId !== owner.workspaceId ||
      !activeWorker(thread) ||
      thread.completedAt !== undefined ||
      owner.jobs.some((id) => !thread.jobs?.some((job) => job.id === id && activeJob(job)))
    );
  };

  yield* hub
    .internalEvents(
      (event) =>
        (event.type === "thread.removed" && tracked.has(event.threadId)) ||
        (event.type === "thread.upsert" && needsReconcile(event.thread)),
      "resource lock owners",
    )
    .pipe(
      Stream.runForEach((event) => {
        const id =
          event.type === "thread.upsert"
            ? event.thread.id
            : event.type === "thread.removed"
              ? event.threadId
              : undefined;
        const workspaceId = id && tracked.get(id)?.workspaceId;
        return id && workspaceId ? reconcile(workspaceId, [id]) : Effect.void;
      }),
      Effect.forkScoped,
    );

  const saved = new Map<WorkspaceId, Map<ThreadId, readonly LockWait[]>>();
  for (const thread of threads) {
    if (!thread.workspaceId || !thread.lockWaits?.length) continue;
    const prior = saved.get(thread.workspaceId) ?? new Map<ThreadId, readonly LockWait[]>();
    prior.set(thread.id, thread.lockWaits);
    saved.set(thread.workspaceId, prior);
  }
  for (const state of yield* store.listWorkspaces) {
    const locks = state.resourceLocks ?? [];
    const prior = saved.get(state.workspace.id) ?? new Map<ThreadId, readonly LockWait[]>();
    if (prior.size || locks.some((lock) => lock.holders.length))
      yield* reconcile(state.workspace.id, members(locks), prior);
  }
  const acquireTool = defineAppTool({
    descriptor: {
      name: "acquire_lock",
      class: "self",
      description:
        "One workspace slot across machines. Capacity defaults to 1. Higher priority first, FIFO ties. No overtaking after 5 releases. Paused waiters yield.",
    },
    audience: ["worker"],
    input: request,
    handle: (id, input) => worker(id, input, "acquire_lock"),
  });
  const releaseTool = defineAppTool({
    descriptor: {
      name: "release_lock",
      class: "self",
      description: "Return your unbound slot or cancel your wait.",
    },
    audience: ["worker"],
    input: Schema.Struct({ name: ResourceName }),
    handle: (id, input) => worker(id, input, "release_lock"),
  });
  return {
    tools: [acquireTool, releaseTool],
    unbind: (id: ThreadId, name: string, workspaceId: WorkspaceId, jobId: string) =>
      serial(
        workspaceId,
        edit(workspaceId, "start_job", (locks) =>
          named(locks, name, (lock) => ({
            ...lock,
            bindings: (lock.bindings ?? []).filter(
              (entry) => entry.threadId !== id || entry.jobId !== jobId,
            ),
          })),
        ),
      ),
    bind: (id: ThreadId, name: string, workspaceId: WorkspaceId, jobId: string) =>
      worker(id, { name }, "start_job", { workspaceId, jobId }),
  };
});
