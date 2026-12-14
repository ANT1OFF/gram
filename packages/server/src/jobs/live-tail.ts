import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { watch } from "node:fs";
import { basename, dirname } from "node:path";

export type PublishTail = (tail: string) => Effect.Effect<void>;

const changes = (listen: (signal: () => void) => () => void) =>
  Stream.callback<void>(
    (queue) => {
      const signal = () => {
        Queue.offerUnsafe(queue, undefined);
      };
      return Effect.acquireRelease(
        Effect.sync(() => {
          const close = listen(signal);
          signal();
          return close;
        }),
        (close) => Effect.sync(close),
      );
    },
    { bufferSize: 1, strategy: "sliding" },
  );

const snapshots = (signals: Stream.Stream<void>, read: Effect.Effect<string>) =>
  signals.pipe(
    Stream.throttle({ cost: () => 1, units: 1, duration: "2 seconds" }),
    Stream.mapEffect(() => read),
    Stream.changes,
    Stream.filter((tail) => tail.length > 0),
  );

export const liveLog = (log: { append(line: string): void; text(): string }) => {
  const listeners = new Set<() => void>();
  return {
    append: (line: string) => {
      log.append(line);
      for (const signal of listeners) signal();
    },
    updates: snapshots(
      changes((signal) => {
        listeners.add(signal);
        return () => listeners.delete(signal);
      }),
      Effect.sync(log.text),
    ),
  };
};

/** Directory watches can miss writes to an open descriptor. Recheck through the same safe read. */
export const adoptedLog = (path: string, read: Effect.Effect<string>) => {
  const events = changes((signal) => {
    try {
      const name = basename(path);
      const watcher = watch(dirname(path), (_event, changed) => {
        if (!changed || changed === name) signal();
      });
      watcher.on("error", () => watcher.close());
      return () => watcher.close();
    } catch {
      return () => {};
    }
  });
  return snapshots(Stream.merge(events, Stream.fromEffectRepeat(Effect.sleep("5 seconds"))), read);
};

/** A failed or disconnected preview must never decide the outcome of the job. */
export const withLiveTail = <A, E>(
  ended: Effect.Effect<A, E>,
  updates: Stream.Stream<string, unknown> | undefined,
  publish: PublishTail | undefined,
) =>
  !updates || !publish
    ? ended
    : Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.forkScoped(updates.pipe(Stream.runForEach(publish), Effect.ignore));
          return yield* ended;
        }),
      );
