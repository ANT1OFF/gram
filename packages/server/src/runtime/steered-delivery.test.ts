import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { FakeAgentControl } from "./fake-agent.ts";
import { recordingDelivery, RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

/** Lets every fiber that can run do so, so "nothing more happened" means something. */
const settle = Effect.gen(function* () {
  for (let i = 0; i < 100; i++) yield* Effect.yieldNow;
});

const waitIdle = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* waitFor("idle", runtimes.status(threadId).pipe(Effect.map((s) => s === "idle")));
  });

const steered = (text: string) => {
  const recorded = recordingDelivery({ text });
  return { ...recorded, delivery: { ...recorded.delivery, steer: true } };
};

/** A running thread whose agent holds the steer of `first`, asked for under `key`, until `answer`. */
const heldDelivery = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const fake = yield* FakeAgentControl;
  const thread = yield* runtimes.create({
    projectRoot: "/work/repo",
    checkout: { kind: "main", path: "/work/repo" },
    input: { text: "one" },
  });
  const session = yield* waitFor(
    "the first send",
    fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
  );
  yield* waitFor("the turn", runtimes.status(thread.id).pipe(Effect.map((s) => s === "running")));
  const asked = yield* Deferred.make<void>();
  const released = yield* Deferred.make<void>();
  yield* fake.setSteerHold(
    Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(released))),
  );
  const first = steered("first");
  const requesting = yield* Effect.forkScoped(
    runtimes.requestSystemDelivery(thread.id, "key", first.delivery),
  );
  yield* Deferred.await(asked);
  const answer = (taken: boolean) =>
    Effect.gen(function* () {
      yield* fake.setSteerFails(!taken);
      yield* Deferred.succeed(released, undefined);
      yield* Fiber.join(requesting);
      yield* fake.setSteerFails(false);
      yield* fake.setSteerHold(undefined);
    });
  const sent = () => session.sent.map((input) => input.text);
  return { runtimes, fake, thread, session, first, answer, sent };
});

describe("a system delivery the agent holds the steer of", () => {
  it.effect("gives way, once refused, to a newer one asked for under its key", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session, first, answer, sent } = yield* heldDelivery;
      const second = steered("second");
      yield* runtimes.requestSystemDelivery(thread.id, "key", second.delivery);
      yield* answer(false);
      yield* session.completeTurn();
      yield* waitFor(
        "the delivery's own turn",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(sent()).toEqual(["one", "second"]);
      expect(first.calls).toEqual(["build"]);
      expect(second.calls).toEqual(["build"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps one asked for under another key waiting for the turn's end", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session, first, answer, sent } = yield* heldDelivery;
      const other = steered("other");
      yield* runtimes.requestSystemDelivery(thread.id, "other", other.delivery);
      yield* answer(true);
      expect(session.steered.map((input) => input.text)).toEqual(["first"]);
      yield* session.completeTurn();
      yield* waitFor(
        "the other's own turn",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(first.calls).toEqual(["build", "accepted"]);
      expect(sent()).toEqual(["one", "other"]);
      expect(other.calls).toEqual(["build"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("stays cancelled when it is cancelled before the agent refuses it", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session, first, answer, sent } = yield* heldDelivery;
      yield* runtimes.cancelSystemDelivery(thread.id, "key");
      yield* answer(false);
      yield* session.completeTurn();
      yield* waitIdle(thread.id);
      yield* settle;
      expect(sent()).toEqual(["one"]);
      expect(first.calls).toEqual(["build"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  for (const taken of [true, false])
    it.effect(
      `isn't left unsettled when the watchdog ends the turn and the agent then ${taken ? "takes" : "refuses"} it`,
      () =>
        Effect.gen(function* () {
          const { runtimes, fake, thread, session, first, answer } = yield* heldDelivery;
          yield* fake.setInterruptBehavior("hang");
          const interrupting = yield* Effect.forkScoped(runtimes.interrupt(thread.id));
          yield* waitFor(
            "the interrupt call",
            Effect.sync(() => session.interrupts === 1),
          );
          yield* TestClock.adjust("5 seconds");
          yield* Fiber.join(interrupting);
          yield* waitFor(
            "the resumed session",
            Effect.sync(() => fake.sessions.length === 2),
          );
          yield* answer(taken);
          yield* settle;
          const resent = fake.sessions[1]!.sent.map((input) => input.text);
          if (taken) {
            expect(first.calls).toEqual(["build", "failed:recovered"]);
            expect(resent).toEqual([]);
          } else {
            expect(first.calls).toEqual(["build", "build"]);
            expect(resent).toEqual(["first"]);
          }
        }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
    );

  it.effect("fails back to its requester when the thread closes before the agent refuses it", () =>
    Effect.gen(function* () {
      const { runtimes, thread, first, answer } = yield* heldDelivery;
      yield* runtimes.close(thread.id);
      yield* answer(false);
      yield* settle;
      expect(first.calls).toEqual(["build", "failed:ended"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});
