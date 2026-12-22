import { describe, expect, it } from "@effect/vitest";
import { InvalidState, SendResult, type ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { ThreadStore } from "../persistence/thread-store.ts";
import { STEER_TOLD_WITHIN_MS, toldInTime } from "./thread-messages.ts";

describe("what the platform is told of a steer", () => {
  it.effect("that it is unconfirmed, once the agent has said nothing for a while", () =>
    Effect.gen(function* () {
      const agent = yield* Deferred.make<{ readonly queued: boolean }>();
      const told = yield* Effect.forkScoped(toldInTime(Deferred.await(agent)));
      yield* TestClock.adjust(STEER_TOLD_WITHIN_MS - 1);
      expect(told.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);
      expect(yield* Fiber.join(told)).toEqual({ queued: false, unconfirmed: true });
    }).pipe(Effect.scoped),
  );

  it.effect("what became of it, and a refusal of a message nobody holds", () =>
    Effect.gen(function* () {
      expect(yield* toldInTime(Effect.succeed({ queued: true }))).toEqual({ queued: true });
      const held = new InvalidState({ message: "It may have it.", kept: "conversation" });
      expect(yield* toldInTime(Effect.fail(held))).toEqual({ queued: false, unconfirmed: true });
      const refused = new InvalidState({ message: "The thread ended." });
      expect(yield* toldInTime(Effect.fail(refused)).pipe(Effect.flip)).toBe(refused);
    }),
  );

  it.effect("while the message itself goes on, and is delivered once under its key", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const threadId = "t1" as ThreadId;
      const project = yield* store.ensureProject({ root: "/synthetic/repo", name: "synthetic" });
      yield* store.insertThread({
        id: threadId,
        projectId: project.id,
        title: "synthetic",
        userNamed: false,
        model: { agent: "claude", model: "synthetic" },
        mode: "default",
        checkout: { kind: "main", path: "/synthetic/repo" },
        labels: [],
        pinned: false,
        parked: false,
        unread: false,
        createdAt: 1,
        lastActivityAt: 1,
      });
      const reached = yield* Deferred.make<void>();
      const agent = yield* Deferred.make<void>();
      let delivered = 0;
      const send = toldInTime(
        store.messageReceipt(
          threadId,
          "m-1",
          ["steer"],
          SendResult,
          InvalidState,
          Effect.gen(function* () {
            yield* Deferred.succeed(reached, undefined);
            yield* Deferred.await(agent);
            delivered++;
            return { queued: false };
          }),
        ),
      );
      const told = yield* Effect.forkScoped(send);
      yield* Deferred.await(reached);
      yield* TestClock.adjust(STEER_TOLD_WITHIN_MS);
      expect(yield* Fiber.join(told)).toEqual({ queued: false, unconfirmed: true });
      expect(delivered).toBe(0);
      yield* Deferred.succeed(agent, undefined);
      expect(yield* send).toEqual({ queued: false });
      expect(delivered).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(ThreadStore.layerSqlite(":memory:").pipe(Layer.orDie))),
  );
});
