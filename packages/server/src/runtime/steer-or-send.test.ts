import { describe, expect, it } from "@effect/vitest";
import { InvalidState, type QueueItemId, type RequestId, type ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "./fake-agent.ts";
import { steerOrSend } from "./steer-or-send.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const waitStatus = (threadId: ThreadId, status: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* waitFor(status, runtimes.status(threadId).pipe(Effect.map((s) => s === status)));
  });

const createRunning = Effect.gen(function* () {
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
  yield* waitStatus(thread.id, "running");
  return { thread, session };
});

const queueOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const summary = (yield* runtimes.snapshot).find((s) => s.thread.id === threadId);
    return (summary?.queue ?? []).map((q) => q.input.text);
  });

describe("steerOrSend", () => {
  it.effect("steers into a running turn, cutting nothing off", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createRunning;
      expect(yield* steerOrSend(runtimes, thread.id, { text: "two" })).toBe("steered");
      expect(session.steered.map((input) => input.text)).toEqual(["two"]);
      expect(session.steeredInterrupt).toEqual([false]);
      expect(yield* queueOf(thread.id)).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("sends to a thread at rest as a turn of its own", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createRunning;
      yield* session.completeTurn();
      yield* waitStatus(thread.id, "idle");
      expect(yield* steerOrSend(runtimes, thread.id, { text: "two" })).toBe("sent");
      expect(session.sent.map((input) => input.text)).toEqual(["one", "two"]);
      expect(session.steered).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("queues behind a turn waiting on an approval", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createRunning;
      yield* session.emit({
        type: "request",
        request: {
          kind: "approval",
          id: "req-1" as RequestId,
          toolName: "Bash",
          displayName: "Bash",
          input: { command: "git push" },
          suggestions: [],
        },
      });
      yield* waitStatus(thread.id, "needsApproval");
      expect(yield* steerOrSend(runtimes, thread.id, { text: "two" })).toBe("queued");
      expect(session.steered).toEqual([]);
      expect(yield* queueOf(thread.id)).toEqual(["two"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("queues what the agent refused mid-turn, once", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const fake = yield* FakeAgentControl;
      const { thread, session } = yield* createRunning;
      yield* fake.setSteerFails(true);
      expect(yield* steerOrSend(runtimes, thread.id, { text: "two" })).toBe("queued");
      expect(session.steered).toEqual([]);
      expect(yield* queueOf(thread.id)).toEqual(["two"]);
      yield* fake.setSteerFails(false);
      yield* session.completeTurn();
      yield* waitFor(
        "the queued send",
        Effect.sync(() => session.sent.length === 2),
      );
      expect(session.sent.map((input) => input.text)).toEqual(["one", "two"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("fails what the agent may have taken, and neither queues nor sends it", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const fake = yield* FakeAgentControl;
      const { thread, session } = yield* createRunning;
      yield* fake.setSteerFails("unconfirmed");
      let used = 0;
      const fallback = Effect.sync(() => {
        used++;
        return { queued: true };
      });
      const failed = yield* Effect.flip(
        steerOrSend(runtimes, thread.id, { text: "two" }, fallback),
      );
      expect(failed).toBeInstanceOf(InvalidState);
      expect(failed.message).toMatch(/may or may not have taken it/);
      expect(used).toBe(0);
      expect(yield* queueOf(thread.id)).toEqual([]);
      yield* fake.setSteerFails(false);
      yield* session.completeTurn();
      yield* waitStatus(thread.id, "idle");
      expect(session.sent.map((input) => input.text)).toEqual(["one"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("tells the user's own steer it may have landed, as a failure, queueing nothing", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const fake = yield* FakeAgentControl;
      const { thread } = yield* createRunning;
      yield* fake.setSteerFails("unconfirmed");
      const failed = yield* Effect.flip(runtimes.steer(thread.id, { text: "two" }));
      expect(failed._tag).toBe("SteerUnconfirmed");
      expect(yield* queueOf(thread.id)).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("goes through the caller's own fallback", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { thread, session } = yield* createRunning;
      yield* session.completeTurn();
      yield* waitStatus(thread.id, "idle");
      let used = 0;
      const fallback = Effect.sync(() => {
        used++;
        return { queued: true };
      });
      expect(yield* steerOrSend(runtimes, thread.id, { text: "two" }, fallback)).toBe("queued");
      expect(used).toBe(1);
      expect(session.sent).toHaveLength(1);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "lets the thread's lock go while a steer waits on its agent, and holds what the agent says meanwhile behind the steer",
    () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const fake = yield* FakeAgentControl;
        const store = yield* ThreadStore;
        const { thread, session } = yield* createRunning;
        const asked = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* fake.setSteerHold(
          Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(release))),
        );
        const steering = yield* Effect.forkScoped(runtimes.steer(thread.id, { text: "two" }));
        yield* Deferred.await(asked);
        // The lock is free: another caller gets through while the agent hasn't answered.
        yield* runtimes.removeQueued(thread.id, "absent" as QueueItemId).pipe(Effect.ignore);
        yield* session.completeTurn("Said while the steer waited.");
        // What the agent says waits behind the steer: its turn doesn't end under the steer.
        for (let i = 0; i < 500; i++) {
          expect(yield* runtimes.status(thread.id)).toBe("running");
          yield* Effect.yieldNow;
        }
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(steering);
        yield* waitStatus(thread.id, "idle");
        const messages = yield* store.listMessages(thread.id);
        const at = (said: string) =>
          messages.findIndex((message) => JSON.stringify(message.parts).includes(said));
        expect(at("two")).toBeGreaterThanOrEqual(0);
        expect(at("Said while the steer waited.")).toBeGreaterThan(at("two"));
        expect(session.steered.map((input) => input.text)).toEqual(["two"]);
      }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});
