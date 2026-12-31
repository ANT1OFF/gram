import { describe, expect, it } from "@effect/vitest";
import type { HostId, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { makeQueueMethods, type QueueMethodsDeps } from "./message-queue.ts";
import * as Semaphore from "effect/Semaphore";

const GONE = "m-gone" as HostId;
const HERE = "m-here" as HostId;

/** A stored thread placed on `hostId`, as far as the boot's send reads one. */
const placed = (id: string, hostId: HostId | undefined) =>
  ({
    id: id as ThreadId,
    parked: false,
    checkout: hostId === undefined ? { path: `/w/${id}` } : { path: `/w/${id}`, hostId },
  }) as unknown as Thread;

/** The boot's send over stub deps, and which threads it drained. */
const bootWith = (threads: ReadonlyArray<Thread>, paired?: (id: HostId) => boolean) =>
  Effect.gen(function* () {
    const drained: Array<ThreadId> = [];
    const lock = yield* Semaphore.make(1);
    const deps = {
      store: {
        loadThreads: Effect.succeed({ threads, queued: new Set(threads.map((t) => t.id)) }),
        updateThread: () => Effect.succeed(threads[0]),
      },
      runtimes: new Map(),
      getRuntime: (threadId: ThreadId) => Effect.succeed({ threadId, lock }),
      drainQueue: (rt: { readonly threadId: ThreadId }) =>
        Effect.sync(() => {
          drained.push(rt.threadId);
        }),
      scheduleAccount: () => Effect.void,
      publishUpsert: () => Effect.void,
      interrupt: () => Effect.void,
      ...(paired === undefined ? {} : { paired }),
    } as unknown as QueueMethodsDeps;
    yield* makeQueueMethods(deps).sendQueuedAtBoot;
    return drained;
  });

const at = (time: number | undefined) => new Map([["q1", { at: time, messages: 1 }]]);

/** Which of `live`'s threads, each stopped at 1000 on a model its agent can't run, a join drains. */
const joinedWith = (live: Readonly<Record<string, object>>) =>
  Effect.gen(function* () {
    const drained: Array<ThreadId> = [];
    const lock = yield* Semaphore.make(1);
    const lastError = { kind: "modelUnavailable", retryable: false, text: "No.", at: 1000 };
    const deps = {
      store: {
        loadThreads: Effect.succeed({
          threads: Object.keys(live).map((id) => ({ ...placed(id, HERE), lastError })),
          queued: new Set(),
        }),
      },
      runtimes: new Map(
        Object.entries(live).map(([threadId, rt]) => [threadId, { threadId, lock, ...rt }]),
      ),
      drainQueue: (rt: { readonly threadId: ThreadId }) =>
        Effect.sync(() => {
          drained.push(rt.threadId);
        }),
    } as unknown as QueueMethodsDeps;
    yield* makeQueueMethods(deps).sendQueuedOn(HERE);
    return drained;
  });

describe("a machine's joining, for threads whose agent can't run their model", () => {
  it.effect("sends only what was sent to them since", () =>
    Effect.gen(function* () {
      const queue = [{ id: "q1" }];
      const drained = yield* joinedWith({
        restored: { queue, queuedAt: new Map() },
        before: { queue, queuedAt: at(999) },
        since: { queue, queuedAt: at(1001) },
        joined: { queue, queuedAt: at(undefined) },
        launching: { queue: [], queuedAt: new Map(), launch: { id: "q2" } },
      });
      expect(drained).toEqual(["since", "joined", "launching"]);
    }),
  );
});

describe("the boot's send of what was left queued", () => {
  it.effect("leaves the queue of a thread whose machine is no longer paired", () =>
    Effect.gen(function* () {
      const drained = yield* bootWith(
        [placed("on-gone", GONE), placed("on-here", HERE), placed("local", undefined)],
        (id) => id !== GONE,
      );
      expect(drained).toEqual(["on-here", "local"]);
    }),
  );

  it.effect("still sends the queue of a thread waiting for its machine to be named", () =>
    Effect.gen(function* () {
      const waiting = { ...placed("waiting", "awaited" as HostId), awaitingMachine: { since: 0 } };
      const drained = yield* bootWith([waiting], () => false);
      expect(drained).toEqual(["waiting"]);
    }),
  );

  it.effect("sends every queue when nothing says which machines are paired", () =>
    Effect.gen(function* () {
      const drained = yield* bootWith([placed("on-gone", GONE), placed("local", undefined)]);
      expect(drained).toEqual(["on-gone", "local"]);
    }),
  );
});
