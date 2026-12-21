import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

/**
 * `read`, for something many ask for at once and each answer of which is large. It runs once at a
 * time, and whoever asked before a run began is given what that run read, so nobody is told less
 * than was true when they asked. An answer is let go once nobody can be given it. `read` must not
 * depend on who asks, as one caller's context runs it for all of them. Not for a caller
 * that holds what `read` waits for, such as a transaction's connection: it would wait on itself.
 */
export const sharedRead = <A, E, R>(read: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
  const gate = Semaphore.makeUnsafe(1);
  let begun = 0;
  let asking = 0;
  let last: { readonly run: number; readonly value: A } | undefined;

  const run = Effect.suspend(() => {
    const number = ++begun;
    last = undefined;
    return Effect.tap(read, (value) =>
      Effect.sync(() => {
        last = { run: number, value };
      }),
    );
  });

  return Effect.suspend(() => {
    const asked = begun;
    asking++;
    return gate
      .withPermits(1)(
        Effect.suspend(() =>
          last !== undefined && last.run > asked ? Effect.succeed(last.value) : run,
        ),
      )
      .pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (--asking === 0) last = undefined;
          }),
        ),
      );
  });
};
