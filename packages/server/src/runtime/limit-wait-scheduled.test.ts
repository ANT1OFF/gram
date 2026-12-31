import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { Timers } from "../embedding/timers.ts";
import {
  CLAUDE_LIMIT,
  fail,
  FIRST_BATCH,
  NOW,
  RESET,
  running,
  settle,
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

/** A scheduler that calls when the test says so, whatever time it was told. */
const calledAtWill = () => {
  const waiting = new Map<string, Deferred.Deferred<void>>();
  const { until } = Effect.runSync(Timers);
  return {
    call: (key: string) =>
      Effect.suspend(() => Deferred.succeed(waiting.get(key)!, undefined).pipe(Effect.asVoid)),
    timers: {
      until: (key: string, at: number) =>
        Effect.gen(function* () {
          const called = yield* Deferred.make<void>();
          waiting.set(key, called);
          yield* Effect.raceFirst(Deferred.await(called), until(key, at));
        }),
      keepRegistered: Effect.void,
    },
  };
};

it.effect("tries a thread at once when the scheduler calls before the limit's reset", () => {
  const scheduler = calledAtWill();
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { thread } = yield* running();
    yield* fail(thread.id, CLAUDE_LIMIT);
    expect((yield* waitOf(thread.id))?.resumeAt).toBeGreaterThan(NOW);
    yield* scheduler.call(`limit:${thread.id}`);
    yield* waitSent(thread.id, 2);
    expect(yield* waitOf(thread.id)).toBeUndefined();
  }).pipe(Effect.provide(RuntimeTestLayer), Effect.provideService(Timers, scheduler.timers));
});

it.effect("waits for the reset again when the limit refuses a thread that was called early", () => {
  const scheduler = calledAtWill();
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const { thread } = yield* running();
    yield* fail(thread.id, CLAUDE_LIMIT);
    yield* scheduler.call(`limit:${thread.id}`);
    yield* waitSent(thread.id, 2);
    yield* fail(thread.id, CLAUDE_LIMIT);
    const wait = yield* waitOf(thread.id);
    expect(wait?.resetsAt).toBe(RESET);
    expect(wait?.resumeAt).toBeGreaterThan(RESET);
    yield* TestClock.setTime(FIRST_BATCH);
    yield* waitSent(thread.id, 3);
  }).pipe(Effect.provide(RuntimeTestLayer), Effect.provideService(Timers, scheduler.timers));
});

it.effect("spaces out threads that are called early together", () => {
  const scheduler = calledAtWill();
  return Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const threads = yield* Effect.all(
      Array.from({ length: 6 }, () => Effect.map(running(), ({ thread }) => thread)),
    );
    for (const thread of threads) yield* fail(thread.id, CLAUDE_LIMIT);
    for (const thread of threads) yield* scheduler.call(`limit:${thread.id}`);
    yield* waitSent(threads[0]!.id, 2);
    yield* settle;
    const last = yield* waitOf(threads[5]!.id);
    expect(last?.cleared).toBe(NOW);
    expect(last?.resumeAt).toBeGreaterThan(NOW);
    expect(last?.resumeAt).toBeLessThan(RESET);
  }).pipe(Effect.provide(RuntimeTestLayer), Effect.provideService(Timers, scheduler.timers));
});
