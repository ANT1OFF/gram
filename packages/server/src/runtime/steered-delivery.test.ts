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

const runningThread = Effect.gen(function* () {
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
  return { runtimes, fake, thread, session };
});

/** A running thread whose agent holds the steer of `first`, asked for under `key`, until `answer`. */
const heldDelivery = Effect.gen(function* () {
  const { runtimes, fake, thread, session } = yield* runningThread;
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
  const answer = (taken: boolean | "unconfirmed") =>
    Effect.gen(function* () {
      yield* fake.setSteerFails(taken === "unconfirmed" ? taken : !taken);
      yield* Deferred.succeed(released, undefined);
      yield* Fiber.join(requesting);
      yield* fake.setSteerFails(false);
      yield* fake.setSteerHold(undefined);
    });
  const sent = () => session.sent.map((input) => input.text);
  return { runtimes, fake, thread, session, first, requesting, released, answer, sent };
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
      yield* settle;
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

  it.effect("is settled, and not sent again, when its requester stops waiting for the agent", () =>
    Effect.gen(function* () {
      const { thread, session, first, requesting, released, sent } = yield* heldDelivery;
      yield* Fiber.interrupt(requesting);
      yield* settle;
      expect(first.calls).toEqual(["build", "failed:sendFailed"]);
      yield* Deferred.succeed(released, undefined);
      yield* session.completeTurn();
      yield* waitIdle(thread.id);
      yield* settle;
      expect(first.calls).toEqual(["build", "failed:sendFailed"]);
      expect(sent()).toEqual(["one"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  for (const when of ["before", "after"] as const)
    it.effect(
      `isn't sent again by a turn error when it is cancelled ${when} the agent takes it`,
      () =>
        Effect.gen(function* () {
          const { runtimes, thread, session, first, answer, sent } = yield* heldDelivery;
          if (when === "before") yield* runtimes.cancelSystemDelivery(thread.id, "key");
          yield* answer(true);
          if (when === "after") yield* runtimes.cancelSystemDelivery(thread.id, "key");
          yield* session.emit(
            { type: "turnEnd", reason: "error", error: "overloaded" },
            { type: "status", status: "idle" },
          );
          yield* waitFor(
            "the turn's end",
            runtimes.status(thread.id).pipe(Effect.map((s) => s !== "running")),
          );
          yield* settle;
          expect(sent()).toEqual(["one"]);
          expect(first.calls).toEqual(["build", "failed:turnError"]);
        }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
    );

  it.effect("lets no other into its turn once the agent may have taken it", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session, first, answer, sent } = yield* heldDelivery;
      const waiting = steered("waiting");
      yield* runtimes.requestSystemDelivery(thread.id, "waiting", waiting.delivery);
      yield* answer("unconfirmed");
      yield* settle;
      expect(first.calls).toEqual(["build", "failed:sendFailed"]);
      const later = steered("later");
      yield* runtimes.requestSystemDelivery(thread.id, "later", later.delivery);
      yield* settle;
      expect(session.steered).toEqual([]);
      expect([waiting.calls, later.calls]).toEqual([[], []]);
      yield* session.completeTurn();
      yield* waitFor(
        "the next delivery's own turn",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(sent()).toEqual(["one", "waiting"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("goes back behind an older one that waits for the turn's end when it is refused", () =>
    Effect.gen(function* () {
      const { runtimes, fake, thread, session } = yield* runningThread;
      const older = recordingDelivery({ text: "older" });
      yield* runtimes.requestSystemDelivery(thread.id, "older", older.delivery);
      const newer = steered("newer");
      yield* fake.setSteerFails(true);
      yield* runtimes.requestSystemDelivery(thread.id, "newer", newer.delivery);
      yield* fake.setSteerFails(false);
      expect(newer.calls).toEqual(["build"]);
      yield* session.completeTurn();
      yield* waitFor(
        "the older one's own turn",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(session.sent.map((input) => input.text)).toEqual(["one", "older"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps its place ahead of a later one when the agent refuses it", () =>
    Effect.gen(function* () {
      const { runtimes, thread, session, answer, sent } = yield* heldDelivery;
      yield* runtimes.requestSystemDelivery(thread.id, "later", steered("later").delivery);
      yield* answer(false);
      yield* session.completeTurn();
      yield* waitFor(
        "the refused one's own turn",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(sent()).toEqual(["one", "first"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});

/** Asks for a delivery whose steer waits on an unhandled event, with `meanwhile` run in that wait. */
const overtaken = (
  meanwhile: (
    runtimes: ThreadRuntimes["Service"],
    threadId: ThreadId,
  ) => Effect.Effect<void, unknown>,
) =>
  Effect.gen(function* () {
    const { runtimes, thread, session } = yield* runningThread;
    const scope = yield* Effect.scope;
    const first = steered("first");
    const requesting = yield* Deferred.make<Fiber.Fiber<void, unknown>>();
    yield* runtimes
      .requestSystemDelivery(thread.id, "key", {
        ...first.delivery,
        build: (turnId, rest) =>
          session.emit({ type: "status", status: "running" }).pipe(
            Effect.andThen(settle),
            Effect.andThen(meanwhile(runtimes, thread.id).pipe(Effect.forkIn(scope))),
            Effect.flatMap((fiber) => Deferred.succeed(requesting, fiber)),
            Effect.andThen(settle),
            Effect.andThen(first.delivery.build(turnId, rest)),
          ),
      })
      .pipe(Effect.andThen(Deferred.await(requesting)), Effect.flatMap(Fiber.join));
    yield* settle;
    return { runtimes, thread, session, first };
  });

describe("a system delivery waiting for the agent's earlier output before its steer", () => {
  it.effect("isn't sent once it is cancelled", () =>
    Effect.gen(function* () {
      const { thread, session, first } = yield* overtaken((runtimes, threadId) =>
        runtimes.cancelSystemDelivery(threadId, "key"),
      );
      expect(session.steered).toEqual([]);
      yield* session.completeTurn();
      yield* waitIdle(thread.id);
      yield* settle;
      expect(session.sent.map((input) => input.text)).toEqual(["one"]);
      expect(first.calls).toEqual(["build"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("gives way to a newer one asked for under its key", () =>
    Effect.gen(function* () {
      const second = steered("second");
      const { session, first } = yield* overtaken((runtimes, threadId) =>
        runtimes.requestSystemDelivery(threadId, "key", second.delivery),
      );
      yield* session.completeTurn();
      yield* settle;
      const reached = [...session.steered, ...session.sent].map((input) => input.text);
      expect(reached.toSorted()).toEqual(["one", "second"]);
      expect(first.calls).toEqual(["build"]);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});
