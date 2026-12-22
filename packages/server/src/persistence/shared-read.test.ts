import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { sharedRead } from "./shared-read.ts";

/** A read that says which run it was, each held until `release` lets it finish. */
const heldRead = Effect.gen(function* () {
  let runs = 0;
  const gates = yield* Effect.forEach([1, 2, 3], () => Deferred.make<void>());
  const read = Effect.suspend(() => {
    const run = ++runs;
    return Effect.as(Deferred.await(gates[run - 1]!), run);
  });
  return {
    shared: sharedRead(read),
    runs: () => runs,
    release: (run: number) => Deferred.succeed(gates[run - 1]!, undefined),
  };
});

const asks = <A, E>(read: Effect.Effect<A, E>, times: number) =>
  Effect.gen(function* () {
    const asking = yield* Effect.forEach(Array.from({ length: times }), () =>
      Effect.forkScoped(read, { startImmediately: true }),
    );
    yield* Effect.yieldNow;
    return asking;
  });

describe("sharedRead", () => {
  it.effect("reads once more for everyone who asked while a read ran", () =>
    Effect.gen(function* () {
      const { shared, runs, release } = yield* heldRead;
      const first = yield* asks(shared, 1);
      const during = yield* asks(shared, 20);
      expect(runs()).toBe(1);

      yield* release(1);
      expect(yield* Fiber.join(first[0]!)).toBe(1);
      yield* release(2);
      const answers = yield* Effect.forEach(during, (fiber) => Fiber.join(fiber));
      expect(new Set(answers)).toEqual(new Set([2]));
      expect(runs()).toBe(2);
    }),
  );

  it.effect("keeps no answer for whoever asks later", () =>
    Effect.gen(function* () {
      const { shared, release } = yield* heldRead;
      yield* release(1);
      yield* release(2);
      expect(yield* shared).toBe(1);
      expect(yield* shared).toBe(2);
    }),
  );

  it.effect("reads again for those waiting when the one reading goes away", () =>
    Effect.gen(function* () {
      const { shared, release } = yield* heldRead;
      const [gone] = yield* asks(shared, 1);
      const waiting = yield* asks(shared, 3);
      yield* Fiber.interrupt(gone!);
      yield* release(2);
      expect(yield* Effect.forEach(waiting, (fiber) => Fiber.join(fiber))).toEqual([2, 2, 2]);
    }),
  );

  it.effect("gives a failure only to the one whose read failed", () =>
    Effect.gen(function* () {
      let runs = 0;
      const held = yield* Deferred.make<void>();
      const shared = sharedRead(
        Effect.suspend(() => {
          const run = ++runs;
          return Deferred.await(held).pipe(
            Effect.andThen(run === 1 ? Effect.fail("unreadable") : Effect.succeed(run)),
          );
        }),
      );
      const [first, ...others] = yield* asks(shared, 3);
      yield* Deferred.succeed(held, undefined);
      expect(yield* Fiber.await(first!)).toEqual(Exit.fail("unreadable"));
      expect(yield* Effect.forEach(others, (fiber) => Fiber.join(fiber))).toEqual([2, 2]);
    }),
  );
});
