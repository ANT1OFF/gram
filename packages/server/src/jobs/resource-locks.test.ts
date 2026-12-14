import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type ResourceLock } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { hasGit } from "../git/test-repo.ts";
import { Orchestration } from "../orchestration/service.ts";
import { allSent, inServer, sentCount } from "../orchestration/service-kit.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  settle,
  spawn,
  waitReal,
  waitSent,
  withServer,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { acquire, queuePositions, release } from "./lock-queue.ts";
import { exitGate } from "./test-exit-gate.ts";

const name = "build";
const first = ThreadId.make("first");
const next = ThreadId.make("next");
const late = ThreadId.make("late");

it("grants by priority then arrival, never preempts and preserves a retry's position", () => {
  let lock: ResourceLock = { name, holders: [first], releases: 0 };
  for (const [threadId, priority] of [
    [late, 0],
    [next, 5],
    [ThreadId.make("tie"), 5],
    [late, 20],
  ] as const) {
    const result = acquire(lock, { id: threadId, threadId, priority });
    if (typeof result === "string") throw new Error(result);
    lock = result;
  }
  expect(lock.holders).toEqual([first]);
  expect(lock.queue?.map((q) => q.threadId)).toEqual([next, "tie", late]);
  expect(queuePositions([lock]).get(late)).toEqual([{ name, behind: "tie" }]);
  const granted = release(lock, first);
  expect(granted.holders).toEqual([next]);
  expect(granted.pending).toEqual([{ threadId: next, id: next }]);
  expect(release(granted, late).releases).toBe(1);
  expect(release(granted, next).holders).toEqual(["tie"]);
});

describe.skipIf(!hasGit)("workspace resource locks", () => {
  it.effect("withdraws a grant released before the waiting worker ends its turn", () =>
    inServer((world) =>
      Effect.gen(function* () {
        const { session, workspaceId } = yield* openOrchestrator(world);
        const owner = yield* spawn(session, { feature: "owner" });
        const waiter = yield* spawn(session, { feature: "waiter" });
        const store = yield* ThreadStore;
        yield* owner.session.callTool("acquire_lock", { name });
        yield* waiter.session.callTool("acquire_lock", { name });
        yield* owner.session.callTool("release_lock", { name });
        yield* waitReal(
          "grant enqueued",
          store
            .getWorkspace(workspaceId)
            .pipe(Effect.map((state) => state.resourceLocks?.[0]?.pending?.length === 0)),
        );
        const queue = (yield* ThreadRuntimes).snapshot.pipe(
          Effect.map((rows) => rows.find((row) => row.thread.id === waiter.thread.id)?.queue),
        );
        expect((yield* queue)?.[0]?.input.text).toContain("granted your queued lock");
        yield* waiter.session.callTool("release_lock", { name });
        expect(yield* queue).toEqual([]);
        yield* waiter.session.callTool("report", { state: "progress", summary: "Released." });
        yield* completeTurn(waiter.session);
        expect(yield* allSent(waiter.thread.id)).toHaveLength(1);
      }),
    ),
  );

  it.effect(
    "queues once, moves a higher priority waiter ahead, and wakes only the grantee plus release observers",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          const owner = yield* spawn(session, { feature: "owner" });
          const normal = yield* spawn(session, { feature: "normal" });
          const urgent = yield* spawn(session, { feature: "urgent" });
          const store = yield* ThreadStore;
          const lock = { name };
          expect(yield* owner.session.callTool("acquire_lock", lock)).toMatchObject({
            state: "granted",
            capacity: 1,
          });
          yield* normal.session.callTool("acquire_lock", { name, capacity: 2 }).pipe(Effect.flip);
          expect(yield* normal.session.callTool("acquire_lock", lock)).toMatchObject({
            state: "queued",
            position: 1,
          });
          yield* normal.session.callTool("acquire_lock", lock);
          yield* completeTurn(normal.session);
          yield* urgent.session.callTool("acquire_lock", { name, priority: 1 });
          yield* completeTurn(urgent.session);
          yield* owner.session.callTool("schedule_wake", {
            condition: { kind: "lockReleased", name },
            note: "released",
          });
          expect((yield* store.getThread(normal.thread.id)).lockWaits).toEqual([
            { name, behind: urgent.thread.id },
          ]);
          expect((yield* store.getThread(urgent.thread.id)).lockWaits).toEqual([
            { name, behind: owner.thread.id },
          ]);
          const ledger = yield* (yield* Orchestration).ledger(workspaceId);
          expect(
            ledger.features.flatMap((f) => f.workers).find((w) => w.threadId === normal.thread.id)
              ?.waitingOnAutomation,
          ).toBe(true);
          yield* TestClock.adjust("40 minutes");
          expect(yield* allSent(urgent.thread.id)).toHaveLength(1);
          expect(yield* allSent(normal.thread.id)).toHaveLength(1);
          const start = performance.now();
          yield* owner.session.callTool("release_lock", lock);
          yield* completeTurn(owner.session);
          expect((yield* sentCount(urgent.thread.id, 2))[1]).toContain(
            "granted your queued lock build",
          );
          expect(performance.now() - start).toBeLessThan(10000);
          expect((yield* sentCount(owner.thread.id, 2))[1]).toContain("released: build");
          expect(yield* allSent(normal.thread.id)).toHaveLength(1);
          expect((yield* store.getThread(urgent.thread.id)).lockWaits).toEqual([]);
          yield* owner.session.callTool("release_lock", lock).pipe(Effect.flip);
          yield* urgent.session.callTool("release_lock", lock);
          expect((yield* sentCount(normal.thread.id, 2))[1]).toContain(
            "granted your queued lock build",
          );
          expect((yield* store.getWorkspace(workspaceId)).resourceLocks).toMatchObject([
            { holders: [normal.thread.id], queue: [], releases: 2 },
          ]);
        }),
      ),
  );

  it.effect(
    "serializes simultaneous requests at capacity, cancels a wait, and frees an archived worker's slot",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          const store = yield* ThreadStore;
          const workers = [
            yield* spawn(session, { feature: "a" }),
            yield* spawn(session, { feature: "b" }),
            yield* spawn(session, { feature: "c" }),
          ];
          const use = { name, capacity: 2 };
          yield* Effect.forEach(workers, (w) => w.session.callTool("acquire_lock", use), {
            concurrency: "unbounded",
          });
          const lock = (yield* store.getWorkspace(workspaceId)).resourceLocks![0]!;
          expect(lock.holders).toHaveLength(2);
          expect(lock.queue).toHaveLength(1);
          const waiter = workers.find((w) => !lock.holders.includes(w.thread.id))!;
          yield* waiter.session.callTool("release_lock", { name });
          expect((yield* store.getThread(waiter.thread.id)).lockWaits).toEqual([]);
          yield* waiter.session.callTool("acquire_lock", use);
          yield* completeTurn(waiter.session);
          yield* (yield* ThreadRuntimes).updateThread(lock.holders[0]!, (row) => ({
            ...row,
            parked: true,
          }));
          expect((yield* sentCount(waiter.thread.id, 2))[1]).toContain("granted");
          expect((yield* store.getWorkspace(workspaceId)).resourceLocks![0]).toMatchObject({
            holders: [lock.holders[1], waiter.thread.id],
            releases: 1,
          });
        }),
      ),
  );

  it.effect("recovers a durable queue and hands off a lost job's slot after restart", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      const { workspaceId: recovered, id } = yield* withServer(
        world,
        Effect.gen(function* () {
          const { session, workspaceId } = yield* openOrchestrator(world);
          const holder = yield* spawn(session, { feature: "build" });
          const queued = yield* spawn(session, { feature: "tests" });
          yield* holder.session.callTool("acquire_lock", { name });
          yield* queued.session.callTool("acquire_lock", { name });
          yield* completeTurn(queued.session);
          yield* completeTurn(holder.session);
          yield* (yield* ThreadRuntimes).updateThread(holder.thread.id, (row) => ({
            ...row,
            jobs: [
              {
                id: "interrupted",
                label: name,
                host: "local",
                startedAt: 0,
                state: "running",
                tail: "",
              },
            ],
          }));
          yield* settle;
          yield* (yield* ThreadStore).updateWorkspace(workspaceId, (state) => ({
            ...state,
            resourceLocks: state.resourceLocks!.map((lock) => ({
              ...lock,
              bindings: [{ threadId: holder.thread.id, jobId: "interrupted" }],
            })),
          }));
          return { workspaceId, id: queued.thread.id };
        }),
      );
      yield* withServer(
        world,
        Effect.gen(function* () {
          const session = yield* waitSent(id, 1);
          expect(session.sent[0]?.text).toContain("granted your queued lock build");
          const store = yield* ThreadStore;
          yield* waitReal(
            "grant acknowledged",
            store
              .getWorkspace(recovered)
              .pipe(Effect.map((state) => state.resourceLocks?.[0]?.pending?.length === 0)),
          );
          expect((yield* store.getWorkspace(recovered)).resourceLocks).toMatchObject([
            { holders: [id], queue: [], releases: 1 },
          ]);
          expect((yield* store.getThread(id)).lockWaits).toEqual([]);
        }),
      );
    }),
  );

  it.effect(
    "repairs a stale queue display and delivers a pending grant once after a paused restart",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        const saved = yield* withServer(
          world,
          Effect.gen(function* () {
            const { session, workspaceId } = yield* openOrchestrator(world);
            const owner = yield* spawn(session, { feature: "owner" });
            const waiter = yield* spawn(session, { feature: "waiter" });
            yield* owner.session.callTool("acquire_lock", { name });
            yield* waiter.session.callTool("acquire_lock", { name });
            yield* completeTurn(waiter.session);
            yield* (yield* Orchestration).setFeaturePaused(workspaceId, "waiter", true);
            yield* owner.session.callTool("release_lock", { name });
            yield* TestClock.adjust("10 seconds");
            expect(yield* allSent(waiter.thread.id)).toHaveLength(1);
            yield* (yield* ThreadRuntimes).updateThread(waiter.thread.id, (row) => ({
              ...row,
              lockWaits: [{ name, behind: owner.thread.id }],
            }));
            return { workspaceId, id: waiter.thread.id };
          }),
        );
        yield* withServer(
          world,
          Effect.gen(function* () {
            const { workspaceId, id } = saved;
            const store = yield* ThreadStore;
            expect((yield* store.getThread(id)).lockWaits).toEqual([]);
            expect(
              (yield* store.getWorkspace(workspaceId)).resourceLocks?.[0]?.pending,
            ).toHaveLength(1);
            expect(yield* allSent(id)).toHaveLength(0);
            yield* (yield* Orchestration).setFeaturePaused(workspaceId, "waiter", false);
            yield* TestClock.adjust("6 seconds");
            expect((yield* sentCount(id, 1))[0]).toContain("granted your queued lock build");
            yield* TestClock.adjust("10 seconds");
            expect(yield* allSent(id)).toHaveLength(1);
            expect((yield* store.getWorkspace(workspaceId)).resourceLocks?.[0]?.pending).toEqual(
              [],
            );
          }),
        );
      }),
  );

  it.effect("runs only under the caller's own slot and hands it off at job exit", () =>
    inServer((world) =>
      Effect.gen(function* () {
        if (process.platform === "win32") return;
        const { thread } = yield* openOrchestrator(world);
        const session = yield* atAutonomy(thread, "full", { workerMode: "bypassPermissions" });
        const a = yield* spawn(session, { feature: "build" });
        const b = yield* spawn(session, { feature: "test" });
        yield* a.session.callTool("acquire_lock", { name });
        yield* b.session.callTool("acquire_lock", { name });
        yield* b.session
          .callTool("start_job", { command: "true", lock: name, label: "cannot run" })
          .pipe(Effect.flip);
        expect((yield* (yield* ThreadStore).getThread(b.thread.id)).jobs ?? []).toEqual([]);
        yield* completeTurn(b.session);
        const gate = yield* exitGate;
        const script = `require("node:net").connect(${gate.port},"127.0.0.1").resume()`;
        yield* a.session.callTool("start_job", {
          label: "build",
          lock: name,
          command: `exec "${process.execPath}" -e '${script}'`,
        });
        const socket = yield* Effect.promise(() => gate.connected);
        yield* a.session.callTool("release_lock", { name }).pipe(Effect.flip);
        yield* a.session
          .callTool("start_job", { command: "true", lock: name, label: "duplicate" })
          .pipe(Effect.flip);
        yield* completeTurn(a.session);
        expect(yield* allSent(b.thread.id)).toHaveLength(1);
        socket.end();
        expect((yield* sentCount(a.thread.id, 2))[1]).toContain("code 0");
        expect((yield* sentCount(b.thread.id, 2))[1]).toContain("granted");
      }),
    ),
  );
});
