import type { Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

export interface RuntimeHooks {
  /**
   * Runs once `ThreadRuntimes.create` has made a thread (and sent its first input), before it
   * returns to its caller: a test holds it to act between a thread's creation and what the caller
   * records of it.
   */
  afterCreate?: ((thread: Thread) => Effect.Effect<void>) | undefined;
  /** Whether the running server's start has sent all it will (`settleBoot`). */
  booted?: boolean | undefined;
}

/** The server's own runtimes, telling `world` of a thread made and of the start's last send. */
export const runtimesOf = (world: RuntimeHooks) =>
  Layer.effect(
    ThreadRuntimes,
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      world.booted = false;
      return ThreadRuntimes.of({
        ...runtimes,
        sendQueuedAtBoot: runtimes.sendQueuedAtBoot.pipe(
          Effect.tap(() => Effect.sync(() => (world.booted = true))),
        ),
        create: (input) =>
          runtimes
            .create(input)
            .pipe(
              Effect.tap((thread) =>
                Effect.suspend(() => world.afterCreate?.(thread) ?? Effect.void),
              ),
            ),
      });
    }),
  );
