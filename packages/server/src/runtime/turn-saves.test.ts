import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { END_WAIT_MS, makeTurnSaves, START_WAIT_MS } from "./turn-saves.ts";

const THREAD = "thread-1" as ThreadId;

/** A save that writes down when it began, and that it was done or stopped. */
const recorded = (told: Array<string>, name: string, takesMs: number) => () =>
  Effect.gen(function* () {
    told.push(`${name} begins`);
    yield* Effect.sleep(takesMs);
    told.push(`${name} saved`);
    return true;
  }).pipe(Effect.onInterrupt(() => Effect.sync(() => void told.push(`${name} stopped`))));

const begun = <A>(effect: Effect.Effect<A>) =>
  Effect.forkScoped(effect, { startImmediately: true });
const over = <A>(fiber: Fiber.Fiber<A>) => fiber.pollUnsafe() !== undefined;

describe("saving the files around turns", () => {
  it.effect("holds a turn's start for a moment only, and nothing is saved after it", () =>
    Effect.gen(function* () {
      const told: Array<string> = [];
      const saves = yield* makeTurnSaves;
      const start = yield* begun(saves.start(THREAD, recorded(told, "start", 60_000)));
      yield* TestClock.adjust(START_WAIT_MS - 1);
      expect(over(start)).toBe(false);
      yield* TestClock.adjust(1);
      expect(over(start)).toBe(true);
      expect(told).toEqual(["start begins", "start stopped"]);
    }).pipe(Effect.scoped),
  );

  it.effect("lets the thread rest while the end is saved, and the next start waits for it", () =>
    Effect.gen(function* () {
      const told: Array<string> = [];
      const saves = yield* makeTurnSaves;
      expect(yield* saves.end(THREAD, recorded(told, "end", 2_000))).toBe(true);
      expect(told).toEqual(["end begins"]);
      const next = yield* begun(saves.start(THREAD, recorded(told, "start", 500)));
      yield* TestClock.adjust(2_000);
      expect(told).toEqual(["end begins", "end saved", "start begins"]);
      yield* TestClock.adjust(500);
      expect(over(next)).toBe(true);
      expect(told.at(-1)).toBe("start saved");
    }).pipe(Effect.scoped),
  );

  it.effect("stops an end that a new turn can't wait for, and saves neither", () =>
    Effect.gen(function* () {
      const told: Array<string> = [];
      const saves = yield* makeTurnSaves;
      yield* saves.end(THREAD, recorded(told, "end", 60_000));
      const next = yield* begun(saves.start(THREAD, recorded(told, "start", 1)));
      yield* TestClock.adjust(START_WAIT_MS);
      expect(over(next)).toBe(true);
      expect(told).toEqual(["end begins", "end stopped"]);
      yield* TestClock.adjust(END_WAIT_MS);
      expect(told).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("skips for longer each time after a start ran late, until an end is saved", () =>
    Effect.gen(function* () {
      const told: Array<string> = [];
      const saves = yield* makeTurnSaves;
      const late = Effect.gen(function* () {
        const before = told.length;
        const start = yield* begun(saves.start(THREAD, recorded(told, "start", 60_000)));
        yield* TestClock.adjust(START_WAIT_MS);
        expect(over(start)).toBe(true);
        return told.length > before;
      });
      expect(yield* late).toBe(true);
      expect(yield* late).toBe(false);
      yield* TestClock.adjust("1 minute");
      expect(yield* late).toBe(true);
      yield* TestClock.adjust("1 minute");
      expect(yield* late).toBe(false);
      yield* saves.end(THREAD, recorded(told, "end", 10));
      yield* TestClock.adjust(10);
      expect(yield* late).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("answers that an end is skipped, and is waited for or stopped when asked", () =>
    Effect.gen(function* () {
      const told: Array<string> = [];
      const saves = yield* makeTurnSaves;
      yield* saves.end(THREAD, recorded(told, "end", END_WAIT_MS * 2));
      const settled = yield* begun(saves.settled(THREAD));
      expect(over(settled)).toBe(false);
      yield* TestClock.adjust(END_WAIT_MS);
      expect(over(settled)).toBe(true);
      expect(told).toEqual(["end begins", "end stopped"]);
      expect(yield* saves.end(THREAD, recorded(told, "again", 1))).toBe(false);
      expect(told).toHaveLength(2);

      const other = "thread-2" as ThreadId;
      const stopped = yield* Deferred.make<void>();
      yield* saves.end(other, () =>
        Effect.never.pipe(Effect.onInterrupt(() => Deferred.succeed(stopped, undefined))),
      );
      yield* saves.drop(other);
      expect(yield* Deferred.isDone(stopped)).toBe(true);
    }).pipe(Effect.scoped),
  );
});
