import { describe, expect, it } from "@effect/vitest";
import { MessageId, type ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import type { SqlClient } from "../platform/unstable.ts";
import * as TestClock from "effect/testing/TestClock";
import { clonedTestStore } from "../persistence/test-database.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl, type FakeSession } from "./fake-agent.ts";
import { STEER_WAIT } from "./steer-landed.ts";
import {
  makeRuntimeTestLayer,
  ClonedRuntimeTestLayer as RuntimeTestLayer,
  waitFor,
} from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";
import type { ServerRecords } from "../persistence/server-records.ts";

/** A running thread whose agent holds each steer until the test lets it go, in order. */
const heldSteers = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const fake = yield* FakeAgentControl;
  const thread = yield* runtimes.create({
    projectRoot: "/work/repo",
    checkout: { kind: "main", path: "/work/repo" },
    input: { text: "A" },
  });
  const session = yield* waitFor(
    "the first send",
    fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
  );
  yield* waitFor("the turn", runtimes.status(thread.id).pipe(Effect.map((s) => s === "running")));
  const asked: Array<Deferred.Deferred<void>> = [];
  const released: Array<Deferred.Deferred<void>> = [];
  for (let i = 0; i < 4; i++) {
    asked.push(yield* Deferred.make<void>());
    released.push(yield* Deferred.make<void>());
  }
  let calls = 0;
  yield* fake.setSteerHold(
    Effect.suspend(() => {
      const call = calls++;
      return Deferred.succeed(asked[call]!, undefined).pipe(
        Effect.andThen(Deferred.await(released[call]!)),
      );
    }),
  );
  const steerAsked = (call: number) => Deferred.await(asked[call]!);
  const release = (call: number) => Deferred.succeed(released[call]!, undefined);
  return { runtimes, fake, thread, session, steerAsked, release };
});

const queueTexts = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const summary = (yield* runtimes.snapshot).find((s) => s.thread.id === threadId);
    return (summary?.queue ?? []).map((q) => q.input.text);
  });

const storedQueue = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    return (yield* store.listQueue(threadId)).map((item) => item.input.text);
  });

const queuedId = (threadId: ThreadId, text: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const summary = (yield* runtimes.snapshot).find((s) => s.thread.id === threadId);
    return summary!.queue.find((q) => q.input.text === text)!.id;
  });

/** Holds the next queue write, once it is stored, until the test lets it go. */
const queueWrite: {
  held?:
    | { readonly stored: Deferred.Deferred<void>; readonly go: Deferred.Deferred<void> }
    | undefined;
} = {};

const holdNextQueueWrite = Effect.gen(function* () {
  const held = { stored: yield* Deferred.make<void>(), go: yield* Deferred.make<void>() };
  queueWrite.held = held;
  return held;
});

const HeldQueueStore = Layer.effect(ThreadStore)(
  Effect.map(ThreadStore, (store) => ({
    ...store,
    putQueue: (threadId, queue) =>
      store.putQueue(threadId, queue).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            const held = queueWrite.held;
            queueWrite.held = undefined;
            return held === undefined
              ? Effect.void
              : Deferred.succeed(held.stored, undefined).pipe(
                  Effect.andThen(Deferred.await(held.go)),
                );
          }),
        ),
      ),
  })),
).pipe(Layer.provideMerge(clonedTestStore));

const runtimesOver = (
  store: Layer.Layer<ThreadStore | ServerRecords | SqlClient.SqlClient, unknown>,
) => makeRuntimeTestLayer(undefined, undefined, undefined, undefined, store);

const QueueWriteHeldLayer = runtimesOver(HeldQueueStore);

/** Lets forked fibers run as far as they can before the test looks. */
const settle = Effect.gen(function* () {
  for (let i = 0; i < 100; i++) yield* Effect.yieldNow;
});

const reply = (session: FakeSession, id: string, text: string, finish: boolean) => {
  const messageId = MessageId.make(id);
  return session.emit(
    { type: "chunk", messageId, chunk: { type: "start", messageId } },
    { type: "chunk", messageId, chunk: { type: "text-start", id: "t" } },
    { type: "chunk", messageId, chunk: { type: "text-delta", id: "t", delta: text } },
    { type: "chunk", messageId, chunk: { type: "text-end", id: "t" } },
    ...(finish ? [{ type: "chunk" as const, messageId, chunk: { type: "finish" as const } }] : []),
  );
};

const transcriptOrder = (threadId: ThreadId, said: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const messages = yield* store.listMessages(threadId);
    return said.map((text) =>
      messages.findIndex((message) => JSON.stringify(message.parts).includes(text)),
    );
  });

describe("steers that wait on their agent", () => {
  it.effect(
    "keeps a queued item queued, and stored, until it is sent; refused ones return in their order",
    () =>
      Effect.gen(function* () {
        const { runtimes, fake, thread, steerAsked, release } = yield* heldSteers;
        expect(yield* runtimes.send(thread.id, { text: "B" })).toEqual({ queued: true });
        expect(yield* runtimes.send(thread.id, { text: "C" })).toEqual({ queued: true });
        yield* fake.setSteerFails(true);
        const b = yield* Effect.forkScoped(
          Effect.exit(runtimes.steerQueued(thread.id, yield* queuedId(thread.id, "B"))),
        );
        yield* steerAsked(0);
        const c = yield* Effect.forkScoped(
          Effect.exit(runtimes.steerQueued(thread.id, yield* queuedId(thread.id, "C"))),
        );
        yield* settle;
        expect(yield* runtimes.send(thread.id, { text: "D" })).toEqual({ queued: true });
        // B is with the agent; C waits its turn to be sent, still queued and still stored.
        expect(yield* queueTexts(thread.id)).toEqual(["C", "D"]);
        expect(yield* storedQueue(thread.id)).toEqual(["C", "D"]);
        yield* release(0);
        yield* steerAsked(1);
        yield* release(1);
        yield* Fiber.join(b);
        yield* Fiber.join(c);
        expect(yield* queueTexts(thread.id)).toEqual(["B", "C", "D"]);
        expect(yield* storedQueue(thread.id)).toEqual(["B", "C", "D"]);
      }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("never puts a sent steer back on the queue when its caller is cut off", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session, steerAsked, release } = yield* heldSteers;
      expect(yield* runtimes.send(thread.id, { text: "B" })).toEqual({ queued: true });
      const steering = yield* Effect.forkScoped(
        runtimes.steerQueued(thread.id, yield* queuedId(thread.id, "B")),
      );
      yield* steerAsked(0);
      const cutOff = yield* Effect.forkScoped(Fiber.interrupt(steering));
      yield* settle;
      yield* release(0);
      yield* Fiber.join(cutOff);
      expect(yield* queueTexts(thread.id)).toEqual([]);
      expect(yield* storedQueue(thread.id)).toEqual([]);
      yield* session.completeTurn();
      yield* waitFor(
        "the thread at rest",
        runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")),
      );
      expect(session.steered.filter((input) => input.text === "B").length).toBeLessThanOrEqual(1);
      expect(session.sent.map((input) => input.text)).toEqual(["A"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "keeps chained steers' transcript in order: steer B, B's reply, steer C, C's reply",
    () =>
      Effect.gen(function* () {
        const { runtimes, thread, session, steerAsked, release } = yield* heldSteers;
        const b = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "steer-B" }));
        yield* steerAsked(0);
        const c = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "steer-C" }));
        // B's first output, which shows the agent took B, before B is decided and C is sent.
        yield* reply(session, "reply-b", "reply-B", false);
        yield* release(0);
        yield* Fiber.join(b);
        yield* steerAsked(1);
        yield* session.emit({
          type: "chunk",
          messageId: MessageId.make("reply-b"),
          chunk: { type: "finish" },
        });
        yield* release(1);
        yield* Fiber.join(c);
        yield* reply(session, "reply-c", "reply-C", true);
        yield* session.completeTurn("end");
        yield* waitFor(
          "the thread at rest",
          runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")),
        );
        const [steerB, replyB, steerC, replyC] = yield* transcriptOrder(thread.id, [
          "steer-B",
          "reply-B",
          "steer-C",
          "reply-C",
        ]);
        expect(steerB).toBeGreaterThanOrEqual(0);
        expect(replyB).toBeGreaterThan(steerB!);
        expect(steerC).toBeGreaterThan(replyB!);
        expect(replyC).toBeGreaterThan(steerC!);
      }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("stops the turn at once for interrupting input while a steer waits on its agent", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session, steerAsked, release } = yield* heldSteers;
      const b = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "B" }));
      yield* steerAsked(0);
      const c = yield* Effect.forkScoped(
        runtimes.steer(thread.id, { text: "C" }, { interrupt: true }),
      );
      yield* waitFor(
        "the stop while B waits",
        Effect.sync(() => session.interrupts > 0),
      );
      expect(session.steered).toEqual([]);
      yield* release(0);
      yield* Fiber.join(b);
      yield* Fiber.join(c);
      yield* waitFor(
        "C as the next turn",
        Effect.sync(() => session.sent.some((input) => input.text.includes("C"))),
      );
      expect(session.steered.map((input) => input.text)).toEqual(["B"]);
      expect(session.sent.filter((input) => input.text.includes("C"))).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  for (const edited of [false, true])
    it.effect(
      `keeps interrupting input first when the steer it interrupted is refused${edited ? ", after an edit" : ""}`,
      () =>
        Effect.gen(function* () {
          const { runtimes, fake, thread, session, steerAsked, release } = yield* heldSteers;
          expect(yield* runtimes.send(thread.id, { text: "B" })).toEqual({ queued: true });
          const b = yield* Effect.forkScoped(
            Effect.exit(runtimes.steerQueued(thread.id, yield* queuedId(thread.id, "B"))),
          );
          yield* steerAsked(0);
          const c = yield* Effect.forkScoped(
            runtimes.steer(thread.id, { text: "C" }, { interrupt: true }),
          );
          yield* waitFor(
            "the stop for C",
            Effect.sync(() => session.interrupts > 0),
          );
          if (edited)
            yield* runtimes.editQueued(thread.id, yield* queuedId(thread.id, "C"), {
              text: "C, edited",
            });
          yield* fake.setSteerFails(true);
          yield* release(0);
          yield* Fiber.join(b);
          yield* Fiber.join(c);
          yield* waitFor(
            "C and then B as turns of their own",
            Effect.sync(() => session.sent.length >= 2),
          );
          expect(session.sent.map((input) => input.text)[1]).toContain(edited ? "C, edited" : "C");
          expect(session.sent.map((input) => input.text)[1]).not.toContain("B");
          expect(yield* queueTexts(thread.id)).toEqual(["B"]);
        }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
    );

  it.effect(
    "sends a queued steer once its removal is stored, though its caller stops waiting just then",
    () =>
      Effect.gen(function* () {
        const { runtimes, thread, session, release } = yield* heldSteers;
        expect(yield* runtimes.send(thread.id, { text: "B" })).toEqual({ queued: true });
        const write = yield* holdNextQueueWrite;
        const steering = yield* Effect.forkScoped(
          runtimes.steerQueued(thread.id, yield* queuedId(thread.id, "B")),
        );
        yield* Deferred.await(write.stored);
        expect(yield* storedQueue(thread.id)).toEqual([]);
        const cutOff = yield* Effect.forkScoped(Fiber.interrupt(steering));
        yield* settle;
        yield* Deferred.succeed(write.go, undefined);
        yield* Fiber.join(cutOff);
        yield* release(0);
        yield* waitFor(
          "B with the agent",
          Effect.sync(() => session.steered.length > 0),
        );
        expect(session.steered.map((input) => input.text)).toEqual(["B"]);
        expect(yield* queueTexts(thread.id)).toEqual([]);
        expect(yield* storedQueue(thread.id)).toEqual([]);
        expect(session.sent.map((input) => input.text)).toEqual(["A"]);
      }).pipe(Effect.scoped, Effect.provide(QueueWriteHeldLayer)),
  );

  for (const cutOff of ["never", "while its removal is stored", "while the server closes"])
    it.effect(
      `puts a queued steer back, stored, when the server closes after its removal and before it starts; its caller cut off ${cutOff}`,
      () =>
        Effect.gen(function* () {
          const store = yield* Layer.build(HeldQueueStore);
          const closing = yield* Scope.make();
          const served = yield* Layer.buildWithScope(
            runtimesOver(Layer.succeedContext(store)),
            closing,
          );
          const { runtimes, thread, session } = yield* Effect.provideContext(heldSteers, served);
          for (const text of ["X", "B", "D"])
            expect(yield* runtimes.send(thread.id, { text })).toEqual({ queued: true });
          const b = yield* Effect.provideContext(queuedId(thread.id, "B"), served);
          const write = yield* holdNextQueueWrite;
          const steering = yield* Effect.forkScoped(
            Effect.exit(runtimes.steerQueued(thread.id, b)),
          );
          yield* Deferred.await(write.stored);
          const cut =
            cutOff === "while its removal is stored"
              ? yield* Effect.forkScoped(Fiber.interrupt(steering))
              : undefined;
          const closed = yield* Effect.forkScoped(Scope.close(closing, Exit.void));
          yield* settle;
          const cutLate =
            cutOff === "while the server closes"
              ? yield* Effect.forkScoped(Fiber.interrupt(steering))
              : undefined;
          yield* settle;
          yield* Deferred.succeed(write.go, undefined);
          yield* Fiber.join(closed);
          const answered = yield* waitFor(
            "the steer's caller answered",
            Effect.sync(() => steering.pollUnsafe()),
          );
          if (cut !== undefined) yield* Fiber.join(cut);
          if (cutLate !== undefined) yield* Fiber.join(cutLate);
          if (cutOff === "never")
            expect(Exit.isSuccess(answered) && Exit.isFailure(answered.value)).toBe(true);
          else expect(Exit.hasInterrupts(answered)).toBe(true);
          expect(session.steered).toEqual([]);
          expect(yield* Effect.provideContext(storedQueue(thread.id), store)).toEqual([
            "X",
            "B",
            "D",
          ]);
        }).pipe(Effect.scoped),
    );

  it.effect(
    "keeps a queued steer queued, and stored, when its caller stops waiting before it is taken",
    () =>
      Effect.gen(function* () {
        const { runtimes, thread, session, steerAsked, release } = yield* heldSteers;
        expect(yield* runtimes.send(thread.id, { text: "B" })).toEqual({ queued: true });
        const first = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "X" }));
        yield* steerAsked(0);
        const steering = yield* Effect.forkScoped(
          runtimes.steerQueued(thread.id, yield* queuedId(thread.id, "B")),
        );
        yield* settle;
        yield* Fiber.interrupt(steering);
        yield* release(0);
        yield* Fiber.join(first);
        yield* settle;
        expect(session.steered.map((input) => input.text)).toEqual(["X"]);
        expect(yield* queueTexts(thread.id)).toEqual(["B"]);
        expect(yield* storedQueue(thread.id)).toEqual(["B"]);
      }).pipe(Effect.scoped, Effect.provide(QueueWriteHeldLayer)),
  );

  it.effect(
    "lets a steer's caller stop waiting: it returns at once, unconfirmed, and frees the thread",
    () =>
      Effect.gen(function* () {
        const { runtimes, thread, session, steerAsked, release } = yield* heldSteers;
        expect(yield* runtimes.send(thread.id, { text: "B" })).toEqual({ queued: true });
        const steering = yield* Effect.forkScoped(
          runtimes.steerQueued(thread.id, yield* queuedId(thread.id, "B")),
        );
        yield* steerAsked(0);
        // B never answers; the caller gives up, and returns without it.
        yield* Fiber.interrupt(steering);
        expect(yield* queueTexts(thread.id)).toEqual([]);
        expect(yield* storedQueue(thread.id)).toEqual([]);
        const kept = (yield* (yield* ThreadStore).listMessages(thread.id)).at(-1);
        expect(kept?.parts).toEqual([{ type: "text", text: "B" }]);
        expect(kept?.metadata?.unconfirmed).toBe(true);
        const next = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "C" }));
        yield* steerAsked(1);
        yield* release(1);
        yield* Fiber.join(next);
        expect(session.steered.map((input) => input.text)).toEqual(["C"]);
        expect(session.sent.map((input) => input.text)).toEqual(["A"]);
        yield* release(0);
      }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "ends a steer its agent never answers as unconfirmed after its bound, and frees the thread",
    () =>
      Effect.gen(function* () {
        const { runtimes, thread, session, steerAsked, release } = yield* heldSteers;
        expect(yield* runtimes.send(thread.id, { text: "B" })).toEqual({ queued: true });
        const steering = yield* Effect.forkScoped(
          Effect.flip(runtimes.steerQueued(thread.id, yield* queuedId(thread.id, "B"))),
        );
        yield* steerAsked(0);
        yield* TestClock.adjust(STEER_WAIT);
        const failed = yield* Fiber.join(steering);
        expect(failed.message).toMatch(/didn't answer the message in time/);
        expect(yield* queueTexts(thread.id)).toEqual([]);
        expect((yield* runtimes.unreadInput(thread.id)).map((input) => input.text)).toEqual(["B"]);
        const next = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "C" }));
        yield* steerAsked(1);
        yield* release(1);
        yield* Fiber.join(next);
        expect(session.steered.map((input) => input.text)).toEqual(["C"]);
        expect(session.sent.map((input) => input.text)).toEqual(["A"]);
        yield* release(0);
      }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});
