import { describe, expect, it } from "@effect/vitest";
import { MessageId, type ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl, type FakeSession } from "./fake-agent.ts";
import { STEER_WAIT } from "./steer-landed.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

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

  it.effect("keeps interrupting input first when the steer it interrupted is refused", () =>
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
      yield* fake.setSteerFails(true);
      yield* release(0);
      yield* Fiber.join(b);
      yield* Fiber.join(c);
      yield* waitFor(
        "C and then B as turns of their own",
        Effect.sync(() => session.sent.length >= 2),
      );
      expect(session.sent.map((input) => input.text)[1]).toContain("C");
      expect(yield* queueTexts(thread.id)).toEqual(["B"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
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
