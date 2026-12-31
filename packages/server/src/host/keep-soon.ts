import type { ThreadId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";

const TRY_AGAIN = "30 seconds";
const LAST_TRY = "10 seconds";

/**
 * Keeps something of a thread beside whoever has news of it, who never waits. The answer takes the
 * news, given what still waits of that thread. What `keep` fails at is tried again until it does
 * not, the newest word on each thread, and `onceMoreAtClose` once more as the scope closes.
 */
export const makeKeeper = <A, E>({
  what,
  keep,
  atOnce = 1,
  onceMoreAtClose,
}: {
  /** As a log names it: "a thread's changes". */
  readonly what: string;
  readonly keep: (threadId: ThreadId, news: A) => Effect.Effect<void, E>;
  readonly atOnce?: number;
  readonly onceMoreAtClose: boolean;
}): Effect.Effect<
  (threadId: ThreadId, news: (waiting: A | undefined) => A) => void,
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const pending = new Map<ThreadId, A>();
    const wake = yield* Queue.sliding<void>(1);
    const keepPending = Effect.suspend(() =>
      Effect.forEach(
        [...pending],
        ([threadId, news]) =>
          keep(threadId, news).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (pending.get(threadId) === news) pending.delete(threadId);
              }),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning(`couldn't keep ${what} in the object store yet`).pipe(
                Effect.annotateLogs({ threadId, cause: Cause.pretty(cause) }),
              ),
            ),
          ),
        { concurrency: atOnce, discard: true },
      ),
    );
    if (onceMoreAtClose)
      yield* Effect.addFinalizer(() => keepPending.pipe(Effect.timeoutOption(LAST_TRY)));
    yield* Effect.suspend(() =>
      pending.size === 0
        ? Queue.take(wake)
        : Queue.take(wake).pipe(Effect.timeoutOption(TRY_AGAIN), Effect.asVoid),
    ).pipe(Effect.andThen(keepPending), Effect.forever, Effect.forkScoped);
    return (threadId, news) => {
      pending.set(threadId, news(pending.get(threadId)));
      Queue.offerUnsafe(wake, undefined);
    };
  });
