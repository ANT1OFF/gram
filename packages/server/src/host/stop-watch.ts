import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { type StopState, stopStatus } from "./stop-resume.ts";

const LOOK_MS = 1_000;
const TOGETHER_MS = 25;
const WAIT_MAX_MS = 25_000;

export interface WatchedStopStatus {
  readonly machines: ReadonlyArray<StopState>;
  /** Changes with `machines`, and only then: give it back as `seen` to wait for the next change. */
  readonly version: string;
}

/**
 * `stopStatus` once it is no longer the one with version `seen`, or as it is after `waitMs`, so
 * whoever starts machines hears of a wanted one at once without asking every second. Without
 * `seen` it answers at once.
 */
export const watchStopStatus = (
  deps: Parameters<typeof stopStatus>[0] & {
    readonly hosts: Pick<RemoteHostsShape, "watch">;
  },
  options: { readonly seen?: string | undefined; readonly waitMs?: number | undefined } = {},
): Effect.Effect<WatchedStopStatus> =>
  Effect.gen(function* () {
    const read = Effect.map(stopStatus(deps), (machines) => ({
      machines,
      version: createHash("sha256").update(JSON.stringify(machines)).digest("base64url"),
    }));
    const { seen } = options;
    const waitMs = Math.min(options.waitMs ?? 0, WAIT_MAX_MS);
    if (seen === undefined || waitMs <= 0) return yield* read;
    const changed = yield* Effect.scoped(
      Effect.gen(function* () {
        const latch = Latch.makeUnsafe(false);
        yield* Effect.acquireRelease(
          Effect.sync(() => deps.hosts.watch(() => latch.openUnsafe())),
          (unwatch) => Effect.sync(unwatch),
        );
        for (;;) {
          latch.closeUnsafe();
          const now = yield* read;
          if (now.version !== seen) return now;
          yield* latch.await.pipe(Effect.timeoutOption(LOOK_MS));
          yield* Effect.sleep(TOGETHER_MS);
        }
      }),
    ).pipe(Effect.timeoutOption(waitMs));
    return changed._tag === "Some" ? changed.value : yield* read;
  });
