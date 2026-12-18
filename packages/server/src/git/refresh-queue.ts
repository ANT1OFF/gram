import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import { GhPriority } from "../github/budget.ts";
import { spotKey, type Spot } from "./checkout-spot.ts";

export interface QueuedRefreshOptions {
  readonly reuseLocal?: boolean;
  readonly scanElsewhere?: boolean;
}

const refresherKey = (key: string, remote: boolean) => `${key}|${remote}`;

/**
 * Coalesces per-checkout refresh requests so concurrent triggers run at most one follow-up pass,
 * upgrading priority to `interactive` and dropping `reuseLocal` / `scanElsewhere: false` if a
 * fresher or fuller refresh arrives while one is already in flight.
 */
export const makeRefreshQueue = (deps: {
  readonly refreshers: FiberMap.FiberMap<string>;
  readonly held: { readonly has: (key: string) => boolean };
  readonly run: (
    spot: Spot,
    options: {
      readonly remote: boolean;
      readonly reuseLocal?: boolean;
      readonly scanElsewhere?: boolean;
    },
  ) => Effect.Effect<void>;
}) => {
  const queuedRuns = new Map<
    string,
    {
      dirty: boolean;
      priority: GhPriority;
      reuseLocal: boolean;
      scanElsewhere: boolean | undefined;
    }
  >();

  return (
    spot: Spot,
    remote: boolean,
    priority: GhPriority = "interactive",
    options: QueuedRefreshOptions = {},
  ) =>
    Effect.suspend(() => {
      const checkout = spotKey(spot);
      if (deps.held.has(checkout)) return Effect.void;
      const key = refresherKey(checkout, remote);
      const running = queuedRuns.get(key);
      if (running !== undefined) {
        running.dirty = true;
        if (priority === "interactive") running.priority = priority;
        if (options.reuseLocal !== true) running.reuseLocal = false;
        if (options.scanElsewhere !== false) running.scanElsewhere = options.scanElsewhere;
        return Effect.void;
      }
      const run = {
        dirty: false,
        priority,
        reuseLocal: options.reuseLocal === true,
        scanElsewhere: options.scanElsewhere,
      };
      queuedRuns.set(key, run);
      const loop: Effect.Effect<void> = Effect.suspend(() =>
        deps
          .run(spot, {
            remote,
            ...(run.reuseLocal ? { reuseLocal: true } : {}),
            ...(run.scanElsewhere === undefined ? {} : { scanElsewhere: run.scanElsewhere }),
          })
          .pipe(Effect.provideService(GhPriority, run.priority)),
      ).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (!run.dirty) {
              queuedRuns.delete(key);
              return Effect.void;
            }
            run.dirty = false;
            return loop;
          }),
        ),
      );
      return FiberMap.run(
        deps.refreshers,
        key,
        loop.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (queuedRuns.get(key) === run) queuedRuns.delete(key);
            }),
          ),
        ),
      ).pipe(Effect.asVoid);
    });
};
