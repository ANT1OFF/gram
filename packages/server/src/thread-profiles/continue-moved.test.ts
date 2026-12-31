// A thread its machine's stop cut off, asked to go on once its folders are back on another disk.
// What it is sent, and when it is owed, is in `continue-lost.test.ts`.
import { describe, expect, it } from "@effect/vitest";
import { type Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { makeMovedContinuation } from "./continue-moved.ts";

const ID = ThreadId.make("t-1");
const LOST = { machineIncident: { at: 1, machine: "Sandbox", state: "lost" } };

const world = (options: { readonly owed?: boolean } = {}) =>
  Effect.gen(function* () {
    const state: { thread: object; endedAt?: number } = { thread: {} };
    const sent: Array<unknown> = [];
    const carryOn = yield* makeMovedContinuation({
      store: {
        getThread: () => Effect.sync(() => ({ id: ID, ...state.thread }) as unknown as Thread),
        lastTurn: () => Effect.sync(() => ({ id: "turn-1", endedAt: state.endedAt })),
      } as unknown as Pick<ThreadStoreShape, "getThread" | "lastTurn">,
      lostTurn: {
        owed: () => Effect.succeed(options.owed ?? true),
        send: (threadId, work) => Effect.sync(() => void sent.push([threadId, work])),
      },
    });
    yield* carryOn([ID]);
    return { state, sent };
  });

describe("carrying on a thread once its machine moved", () => {
  it.effect("waits for the lost session to have ended the turn, and asks it once", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { state, sent } = yield* world();
        yield* TestClock.adjust("10 seconds");
        state.thread = LOST;
        yield* TestClock.adjust("10 seconds");
        expect(sent).toEqual([]);
        state.endedAt = 2;
        yield* TestClock.adjust("1 second");
        expect(sent).toEqual([[ID, "saved"]]);
        yield* TestClock.adjust("5 minutes");
        expect(sent).toHaveLength(1);
      }),
    ),
  );

  it.effect("asks nothing of one that is not owed, or that another thread spawned", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const notOwed = yield* world({ owed: false });
        const spawned = yield* world();
        notOwed.state.thread = LOST;
        spawned.state.thread = { ...LOST, spawnedBy: { threadId: "t-0" } };
        for (const { state } of [notOwed, spawned]) state.endedAt = 2;
        yield* TestClock.adjust("5 seconds");
        expect([...notOwed.sent, ...spawned.sent]).toEqual([]);
      }),
    ),
  );

  it.effect("gives up on one whose machine is never said to be lost", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { state, sent } = yield* world();
        yield* TestClock.adjust("121 seconds");
        Object.assign(state, { thread: LOST, endedAt: 2 });
        yield* TestClock.adjust("10 seconds");
        expect(sent).toEqual([]);
      }),
    ),
  );
});
