import type { ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

/** The most a turn's start waits for its files to be saved, the save still running included. */
export const START_WAIT_MS = 3_000;
/** The most the files a turn left are given to be saved, while the thread rests. */
export const END_WAIT_MS = 120_000;

const SKIP_FIRST_MS = 60_000;
const SKIP_MAX_MS = 60 * 60_000;
const ENDS_AT_ONCE = 8;

/** Saves files within so many milliseconds, and answers whether it did. */
export type Save = (withinMs: number) => Effect.Effect<boolean>;

interface Late {
  times: number;
  skipUntil: number;
}
interface Saves {
  ending: Fiber.Fiber<void> | undefined;
  readonly start: Late;
  readonly end: Late;
}

const ranLate = (threadId: ThreadId, late: Late, at: "start" | "end") =>
  Effect.gen(function* () {
    const skipMs = Math.min(SKIP_MAX_MS, SKIP_FIRST_MS * 2 ** late.times);
    late.times += 1;
    late.skipUntil = (yield* Clock.currentTimeMillis) + skipMs;
    yield* Effect.logWarning("a thread's files took too long to save around a turn").pipe(
      Effect.annotateLogs({ threadId, at, skipMs }),
    );
  });

const inTime = (late: Late) => {
  late.times = 0;
  late.skipUntil = 0;
};

const skips = (late: Late) => Effect.map(Clock.currentTimeMillis, (now) => now < late.skipUntil);

/**
 * When the files around a thread's turns are saved. The start of a turn waits for its save, since
 * the agent may only begin after it, but never for longer than `START_WAIT_MS`; one that isn't done
 * by then is stopped, so that nothing the agent does ends up in it. The end's save runs on while the
 * thread rests, and a turn that starts meanwhile waits for it within the same limit, then stops it.
 * After a save that ran out of time the next ones are skipped, for longer each time.
 */
export const makeTurnSaves = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const slots = yield* Semaphore.make(ENDS_AT_ONCE);
  const threads = new Map<ThreadId, Saves>();
  const savesOf = (threadId: ThreadId): Saves => {
    const known = threads.get(threadId);
    if (known !== undefined) return known;
    const made: Saves = {
      ending: undefined,
      start: { times: 0, skipUntil: 0 },
      end: { times: 0, skipUntil: 0 },
    };
    threads.set(threadId, made);
    return made;
  };

  const limited = (threadId: ThreadId, at: "start" | "end", save: Save, withinMs: number) =>
    Effect.gen(function* () {
      const saves = savesOf(threadId);
      const began = yield* Clock.currentTimeMillis;
      const saved = Option.getOrUndefined(
        yield* save(withinMs).pipe(Effect.timeoutOption(withinMs)),
      );
      const took = (yield* Clock.currentTimeMillis) - began;
      if (saved === true) {
        inTime(saves[at]);
        const nextStartHasLittleToRead = at === "end";
        if (nextStartHasLittleToRead) inTime(saves.start);
      } else if (saved === undefined || took >= withinMs * 0.8)
        yield* ranLate(threadId, saves[at], at);
    });

  return {
    start: (threadId: ThreadId, save: Save) =>
      Effect.gen(function* () {
        const saves = savesOf(threadId);
        const began = yield* Clock.currentTimeMillis;
        const { ending } = saves;
        if (ending !== undefined) {
          const ended = yield* Fiber.await(ending).pipe(Effect.timeoutOption(START_WAIT_MS));
          if (Option.isNone(ended)) {
            yield* Fiber.interrupt(ending);
            yield* ranLate(threadId, saves.end, "end");
            return;
          }
        }
        if (yield* skips(saves.start)) return;
        const left = START_WAIT_MS - ((yield* Clock.currentTimeMillis) - began);
        if (left > 0) yield* limited(threadId, "start", save, left);
      }),
    /** Begins the save and returns; false where it is skipped. */
    end: (threadId: ThreadId, save: Save) =>
      Effect.gen(function* () {
        const saves = savesOf(threadId);
        if (yield* skips(saves.end)) return false;
        const before = saves.ending;
        const ending: Fiber.Fiber<void> = yield* (
          before === undefined ? Effect.void : Fiber.interrupt(before)
        ).pipe(
          Effect.andThen(slots.withPermits(1)(limited(threadId, "end", save, END_WAIT_MS))),
          Effect.forkIn(scope, { startImmediately: true }),
        );
        saves.ending = ending;
        ending.addObserver(() => {
          if (saves.ending === ending) saves.ending = undefined;
        });
        return true;
      }),
    /** Waits until the files of the thread's last turn are saved, or won't be. */
    settled: (threadId: ThreadId) =>
      Effect.suspend(() => {
        const ending = threads.get(threadId)?.ending;
        return ending === undefined ? Effect.void : Effect.asVoid(Fiber.await(ending));
      }),
    /** Stops a save that still runs: the thread's folder goes. */
    drop: (threadId: ThreadId) =>
      Effect.suspend(() => {
        const ending = threads.get(threadId)?.ending;
        threads.delete(threadId);
        return ending === undefined ? Effect.void : Fiber.interrupt(ending);
      }),
  };
});

export type TurnSaves = Effect.Success<typeof makeTurnSaves>;
