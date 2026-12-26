import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { Timers } from "../embedding/timers.ts";
import {
  CLAUDE_LIMIT,
  fail,
  FIRST_BATCH,
  NOW,
  running,
  waitOf,
  waitSent,
} from "./limit-wait-fixtures.ts";
import { RuntimeTestLayer } from "./test-harness.ts";

it.effect(
  "tells the scheduler when a thread's usage limit resets, and goes on once it calls",
  () => {
    const asked: Array<{ key: string; at: number }> = [];
    const { until } = Effect.runSync(Timers);
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const { thread } = yield* running();
      yield* fail(thread.id, CLAUDE_LIMIT);
      const wait = yield* waitOf(thread.id);
      expect(asked.at(-1)).toEqual({ key: `limit:${thread.id}`, at: wait?.resumeAt });
      yield* TestClock.setTime(FIRST_BATCH);
      yield* waitSent(thread.id, 2);
      expect(yield* waitOf(thread.id)).toBeUndefined();
    }).pipe(
      Effect.provide(RuntimeTestLayer),
      Effect.provideService(Timers, {
        until: (key, at) =>
          Effect.andThen(
            Effect.sync(() => void asked.push({ key, at })),
            until(key, at),
          ),
        keepRegistered: Effect.void,
      }),
    );
  },
);
