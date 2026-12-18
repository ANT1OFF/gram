import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { adoptedLog, liveLog, withLiveTail } from "./live-tail.ts";
import { logTail } from "./process.ts";

it.effect("keeps the latest scrubbed burst and stops the preview before publishing exit", () =>
  Effect.gen(function* () {
    const seen: string[] = [];
    const log = liveLog(logTail());
    const end = yield* Deferred.make<number>();
    const watch = withLiveTail(Deferred.await(end), log.updates, (text) =>
      Effect.sync(() => {
        seen.push(text);
      }),
    );
    log.append("first");
    const fiber = yield* Effect.forkScoped(watch);
    yield* TestClock.adjust("100 millis");
    expect(seen).toEqual(["first"]);
    for (let i = 0; i < 100; i++) log.append("compiling " + i);
    log.append("TEST_TOKEN=privateValue");
    yield* TestClock.adjust("500 millis");
    expect(seen).toHaveLength(1);
    yield* TestClock.adjust("2 seconds");
    expect(seen).toHaveLength(2);
    expect(seen[1]?.split("\n")).toHaveLength(20);
    expect(seen[1]).toContain("compiling 99");
    expect(seen[1]).not.toContain("privateValue");
    yield* Deferred.succeed(end, 7);
    expect(yield* Fiber.join(fiber)).toBe(7);
    log.append("late");
    yield* TestClock.adjust("10 seconds");
    expect(seen).toHaveLength(2);
  }),
);

it.effect("a broken preview leaves the authoritative result intact", () =>
  Effect.gen(function* () {
    const end = yield* Deferred.make<number>();
    const watch = withLiveTail(
      Deferred.await(end),
      Stream.fail(new Error("offline")),
      () => Effect.void,
    );
    const fiber = yield* Effect.forkScoped(watch);
    yield* TestClock.adjust("1 second");
    expect(fiber.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(end, 3);
    expect(yield* Fiber.join(fiber)).toBe(3);
  }),
);

it.effect(
  "refreshes an adopted log even when its directory cannot be watched and stops on close",
  () =>
    Effect.gen(function* () {
      let value = "first";
      let reads = 0;
      const seen: string[] = [];
      const updates = adoptedLog(
        "missing-directory/job.log",
        Effect.sync(() => {
          reads++;
          return value;
        }),
      );
      const fiber = yield* updates.pipe(
        Stream.runForEach((line) =>
          Effect.sync(() => {
            seen.push(line);
          }),
        ),
        Effect.forkScoped,
      );
      yield* TestClock.adjust("1 second");
      expect(seen).toEqual(["first"]);
      value = "next";
      yield* TestClock.adjust("10 seconds");
      expect(seen).toEqual(["first", "next"]);
      yield* Fiber.interrupt(fiber);
      const stopped = reads;
      yield* TestClock.adjust("10 seconds");
      expect(reads).toBe(stopped);
    }),
);
