import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as Semaphore from "effect/Semaphore";

/**
 * Completes once the server answers, given by the server's entry. Undefined where no start is
 * held up, as in a test of one service: work for after a start then runs at once.
 */
export const ServerAnswers = Context.Reference<Effect.Effect<void> | undefined>(
  "@gram/server/ServerAnswers",
  { defaultValue: () => undefined },
);

/** Waits until the server answers, or not at all where no start is held up. */
export const serverAnswers = Effect.flatMap(ServerAnswers, (answers) => answers ?? Effect.void);

/** Runs the work given to it when its turn comes. */
export type InTurn = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

/** Has the work given to it wait until the server answers, and then run `atOnce` at a time. */
export const turnsAfterStart = (atOnce: number): Effect.Effect<InTurn> =>
  Effect.map(ServerAnswers, (answers): InTurn => {
    if (answers === undefined) return identity;
    const turns = Semaphore.makeUnsafe(atOnce);
    return (work) => Effect.andThen(answers, turns.withPermits(1)(work));
  });

/**
 * Leaves `work` for after the start: it runs in the scope, `settle` after the server answers. Run
 * here and waited for where no start is held up.
 */
export const afterStart = <R>(work: Effect.Effect<void, never, R>, settle: Duration.Input) =>
  Effect.gen(function* () {
    const answers = yield* ServerAnswers;
    if (answers === undefined) return yield* work;
    yield* Effect.forkScoped(
      answers.pipe(Effect.andThen(Effect.sleep(settle)), Effect.andThen(work)),
    );
  });
