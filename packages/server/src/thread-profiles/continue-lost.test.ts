// The turn a machine gone for good took with it, carried on where the thread moved to. Over the
// real runtime; which moves ask for it is in `move.test.ts`.
import { describe, expect, it } from "@effect/vitest";
import { applySettingsPatch, InvalidState, LOCAL_HOST_ID } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import type { TurnId } from "@gram/contracts";
import type { CutTurn } from "../embedding/event-sink.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ContinuationBudget } from "../runtime/continuation-budget.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { machineAwayEnded } from "../runtime/machine-ended.ts";
import { MACHINE_RESTART_CONTINUATIONS } from "../runtime/machine-restart.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { finishMove } from "./move.ts";
import { makeLostContinuation } from "./continue-lost.ts";

const running = (continueCutTurns = true) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const fake = yield* FakeAgentControl;
    yield* store.updateSettings((settings) =>
      applySettingsPatch(settings, { hosting: { enabled: true } }),
    );
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      input: { text: "write to the customer" },
    });
    const session = yield* waitFor(
      "the first send",
      fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
    );
    const told: Array<CutTurn> = [];
    const receiver = { hears: true };
    const sink = {
      turnsCut: (cuts: ReadonlyArray<CutTurn>) =>
        Effect.sync(() => {
          told.push(...cuts);
          return receiver.hears;
        }),
    };
    const lost = makeLostContinuation({ continueCutTurns }, store, runtimes, sink);
    const move = runtimes.relocate(thread.id, {
      from: thread.checkout,
      prepare: Effect.succeed({ ...thread.checkout, path: "/work/new-machine" }),
      endWork: true,
    });
    const sentAfter = waitFor(
      "a send on the new machine",
      fake.latest(thread.id).pipe(Effect.map((s) => s !== session && s.sent.length > 0 && s)),
    );
    return { runtimes, store, fake, thread, session, lost, move, sentAfter, told, sink, receiver };
  });

const leftRunning = (world: Effect.Success<ReturnType<typeof running>>) =>
  Effect.gen(function* () {
    const { runtimes, thread, session } = world;
    yield* session.emit({
      type: "backgroundTasks",
      tasks: [{ taskId: "helper", kind: "subagent", description: "Count", startedAt: 0 }],
    });
    yield* session.completeTurn("both helpers are at work");
    yield* waitFor(
      "the turn's end with its helper still at work",
      Effect.all([runtimes.summaryOf(thread.id), runtimes.workingAfterTurn]).pipe(
        Effect.map(([s, ids]) => s?.status === "idle" && ids.includes(thread.id)),
      ),
    );
  });

describe("carrying on a turn its machine took with it", () => {
  it.effect("asks the thread to go on where it moved to, and not to do anything twice", () =>
    Effect.gen(function* () {
      const { store, thread, lost, move, sentAfter, told } = yield* running();
      const cut = yield* store.lastTurn(thread.id);
      expect(yield* lost.owed(thread)).toBe(true);
      expect(told).toEqual([{ threadId: thread.id, turnId: cut?.id, startedAt: cut?.startedAt }]);
      yield* move;
      yield* lost.send(thread.id);
      const next = yield* sentAfter;
      expect(next.options.cwd).toBe("/work/new-machine");
      expect(next.sent).toHaveLength(1);
      expect(JSON.stringify(next.sent[0])).toContain("don't do it twice");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("recovers the continuation from the persisted checkout after relocation", () =>
    Effect.gen(function* () {
      const { runtimes, store, thread, lost, sentAfter } = yield* running();
      const cut = yield* store.lastTurn(thread.id);
      expect(yield* lost.owed(thread)).toBe(true);
      const at = yield* Clock.currentTimeMillis;
      yield* runtimes.relocate(thread.id, {
        from: thread.checkout,
        prepare: Effect.succeed({ ...thread.checkout, path: "/work/next", hostId: LOCAL_HOST_ID }),
        endWork: true,
        rewrite: (current) => ({
          ...current,
          moveContinuation: {
            hostId: LOCAL_HOST_ID,
            at,
            turnId: cut!.id,
            saved: true,
            words: "Finish the report",
          },
        }),
      });
      const placed = yield* store.getThread(thread.id);
      expect(placed.moveContinuation?.turnId).toBe(cut!.id);
      yield* finishMove(store, lost, placed);
      expect(JSON.stringify((yield* sentAfter).sent[0])).toContain("Finish the report");
      expect((yield* store.getThread(thread.id)).moveContinuation).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("does not repeat a turn completed while its move was being prepared", () =>
    Effect.gen(function* () {
      const { runtimes, store, thread, session, lost } = yield* running();
      const cut = yield* store.lastTurn(thread.id);
      expect(yield* lost.owed(thread)).toBe(true);
      yield* session.completeTurn("sent");
      yield* waitFor(
        "the finished turn",
        runtimes.summaryOf(thread.id).pipe(Effect.map((s) => s?.status === "idle")),
      );
      const notices: string[] = [];
      const recovered = makeLostContinuation(
        { continueCutTurns: true },
        store,
        {
          cutAtBoot: [],
          sendNotice: (_, key) =>
            Effect.sync(() => {
              notices.push(key);
              return { queued: true, steered: false, replaced: false };
            }),
        },
        undefined,
      );
      yield* recovered.send(thread.id, "saved", undefined, {
        turnId: cut!.id,
        hostId: LOCAL_HOST_ID,
      });
      expect(notices).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("leaves it to a message that waits, which opens the thread by itself", () =>
    Effect.gen(function* () {
      const { runtimes, store, thread, lost, move, sentAfter } = yield* running();
      yield* runtimes.send(thread.id, { text: "and the invoice" });
      yield* move;
      const next = yield* sentAfter;
      expect(JSON.stringify(next.sent[0])).toContain("and the invoice");
      yield* runtimes.send(thread.id, { text: "one more" });
      yield* lost.send(thread.id);
      expect(yield* store.listQueue(thread.id)).toHaveLength(1);
      expect(next.sent).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("owes nothing without the option, or once the turn has ended", () =>
    Effect.gen(function* () {
      const { store, thread, lost, move, sink } = yield* running();
      expect(yield* makeLostContinuation({}, store, yield* ThreadRuntimes, sink).owed(thread)).toBe(
        false,
      );
      yield* move;
      expect(yield* lost.owed(yield* store.getThread(thread.id))).toBe(false);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("owes a turn that already ended because its machine was lost", () =>
    Effect.gen(function* () {
      const { store, thread, lost, move, sentAfter } = yield* running();
      yield* move;
      const failed = yield* store.updateThread(thread.id, (current) => ({
        ...current,
        machineIncident: { at: 1, machine: "Sandbox", state: "lost" as const },
      }));
      expect(yield* lost.owed(failed)).toBe(true);
      yield* lost.send(thread.id);
      expect(JSON.stringify((yield* sentAfter).sent[0])).toContain("don't do it twice");
      expect((yield* store.getThread(thread.id)).machineIncident).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "owes nothing for a turn that finished before its idle session's machine was lost",
    () =>
      Effect.gen(function* () {
        const { runtimes, store, thread, session, lost, told } = yield* running();
        yield* session.completeTurn("sent the email");
        yield* waitFor(
          "the thread at rest",
          runtimes.summaryOf(thread.id).pipe(Effect.map((s) => s?.status === "idle")),
        );
        yield* session.end(machineAwayEnded("box"));
        const failed = yield* waitFor(
          "the incident",
          store
            .getThread(thread.id)
            .pipe(Effect.map((t) => t.machineIncident?.state === "lost" && t)),
        );
        expect(yield* lost.owed(failed)).toBe(false);
        expect(told).toEqual([]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("owes a finished turn whose helpers its machine takes, and says so once moved", () =>
    Effect.gen(function* () {
      const world = yield* running();
      const { store, thread, lost, move, sentAfter } = world;
      yield* leftRunning(world);
      const last = yield* store.lastTurn(thread.id);
      expect(last?.reason).toBe("completed");
      expect(yield* lost.owed(thread)).toBe(true);
      yield* move;
      yield* lost.send(thread.id, undefined, undefined, {
        turnId: last!.id,
        hostId: LOCAL_HOST_ID,
        background: true,
      });
      const said = JSON.stringify((yield* sentAfter).sent[0]);
      expect(said).toContain("left running in the background stopped with it");
      expect(said).not.toContain("your last turn was cut off");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("owes it too once the session has ended with its machine", () =>
    Effect.gen(function* () {
      const world = yield* running();
      const { runtimes, store, thread, session, lost } = world;
      yield* leftRunning(world);
      yield* session.end(machineAwayEnded("box"));
      const failed = yield* waitFor(
        "the incident",
        store
          .getThread(thread.id)
          .pipe(Effect.map((t) => t.machineIncident?.state === "lost" && t)),
      );
      expect(failed.machineIncident?.background).toBe(true);
      expect(yield* lost.owed(failed)).toBe(true);
      yield* TestClock.adjust("181 minutes");
      const later = makeLostContinuation({ continueCutTurns: true }, store, runtimes, undefined);
      expect(yield* later.owed(failed)).toBe(false);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("still owes it two hours later, as long as a new machine may take", () =>
    Effect.gen(function* () {
      const { store, thread, lost, move } = yield* running();
      yield* move;
      const failed = yield* store.updateThread(thread.id, (current) => ({
        ...current,
        machineIncident: { at: 1, machine: "Sandbox", state: "lost" as const },
      }));
      yield* TestClock.adjust("2 hours");
      expect(yield* lost.owed(failed)).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("owes nothing for a machine lost more than three hours ago", () =>
    Effect.gen(function* () {
      const { store, thread, lost, move } = yield* running();
      yield* move;
      const failed = yield* store.updateThread(thread.id, (current) => ({
        ...current,
        machineIncident: { at: 1, machine: "Sandbox", state: "lost" as const },
      }));
      yield* TestClock.adjust("181 minutes");
      expect(yield* lost.owed(failed)).toBe(false);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("still owes it on the retry of a move that failed after it ended the turn", () =>
    Effect.gen(function* () {
      const { runtimes, store, thread, lost, move, sentAfter } = yield* running();
      expect(yield* lost.owed(thread)).toBe(true);
      const failed = yield* runtimes
        .relocate(thread.id, {
          from: thread.checkout,
          prepare: Effect.fail(new InvalidState({ message: "no room", threadId: thread.id })),
          endWork: true,
        })
        .pipe(Effect.flip);
      expect(failed.message).toBe("no room");
      expect((yield* store.lastTurn(thread.id))?.endedAt).toBeDefined();
      expect(yield* lost.owed(yield* store.getThread(thread.id))).toBe(true);
      yield* move;
      yield* lost.send(thread.id);
      expect((yield* sentAfter).sent).toHaveLength(1);
      expect(yield* lost.owed(yield* store.getThread(thread.id))).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("owes nothing the event sink's receiver has not heard of", () =>
    Effect.gen(function* () {
      const { thread, lost, receiver } = yield* running();
      receiver.hears = false;
      expect(yield* lost.owed(thread)).toBe(false);
      receiver.hears = true;
      expect(yield* lost.owed(thread)).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("leaves a turn its person stopped, and a thread that is done", () =>
    Effect.gen(function* () {
      const { store, thread, lost } = yield* running();
      expect(yield* lost.owed({ ...thread, completedAt: 1 })).toBe(false);
      yield* store.putWakeStop(thread.id, "an-earlier-turn" as TurnId);
      expect(yield* lost.owed(thread)).toBe(true);
      yield* store.putWakeStop(thread.id, (yield* store.lastTurn(thread.id))!.id);
      expect(yield* lost.owed(thread)).toBe(false);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("stops asking once the thread was carried on too often", () =>
    Effect.gen(function* () {
      const { runtimes, store, thread, move, fake, session } = yield* running();
      const continuationBudget = ContinuationBudget.inMemory();
      const now = yield* Clock.currentTimeMillis;
      while (
        continuationBudget.spendDurably(thread.id, MACHINE_RESTART_CONTINUATIONS, now) === "spent"
      );
      const lost = makeLostContinuation(
        { continueCutTurns: true },
        store,
        {
          cutAtBoot: runtimes.cutAtBoot,
          sendNotice: runtimes.sendNotice,
          continuationBudget,
        },
        undefined,
      );
      yield* move;
      yield* lost.send(thread.id);
      for (let i = 0; i < 50; i++) yield* Effect.yieldNow;
      expect(yield* fake.latest(thread.id)).toBe(session);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
