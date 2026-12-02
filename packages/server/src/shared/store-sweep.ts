import type { WorkspaceId } from "@gram/contracts";
import { SHARED_CLEAR_SHARE } from "@gram/contracts/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { SharedLog } from "./shared-log.ts";
import type { StoreBodies } from "./store-bodies.ts";

/**
 * How long the store keeps an earlier version after it was replaced or deleted, unless it needs
 * the room sooner: a file's current version is never dropped.
 */
export const SHARED_STORE_KEEP_FOR = Duration.days(14);
const AGE_SWEEP_EVERY = Duration.hours(1);

/**
 * How the store makes room and ages out what it keeps: it drops earlier versions' bodies, those
 * replaced longest ago first, and never a path's latest version, marking the log before removing a
 * body so the log never claims one the store no longer has. A sweep for room goes down to
 * `SHARED_CLEAR_SHARE` of the ceiling, so the next bodies fit without another. It runs in the
 * workspace's one store worker, so it never races a body being kept.
 */
export const storeSweep = (
  log: SharedLog,
  bodies: StoreBodies,
  keepForInput: Duration.Input = SHARED_STORE_KEEP_FOR,
) => {
  const keepFor = Duration.toMillis(Duration.fromInputUnsafe(keepForInput));
  const sweptDownTo = Math.floor(bodies.maxBytes * SHARED_CLEAR_SHARE);

  const sweep = (
    workspaceId: WorkspaceId,
    why: "room" | "age",
    spare: ReadonlySet<string>,
    more: (replaced: number) => boolean,
  ) =>
    Effect.gen(function* () {
      const earlier = yield* log.earlier(workspaceId);
      let versions = 0;
      let bytes = 0;
      for (const body of earlier) {
        if (spare.has(body.sha256)) continue;
        if (!more(body.replaced)) break;
        yield* log.dropped(workspaceId, [body.sha256]);
        bytes += yield* Effect.promise(() => bodies.drop(workspaceId, body.sha256));
        versions += 1;
      }
      if (versions > 0)
        yield* Effect.logInfo("shared folder: the store dropped earlier versions").pipe(
          Effect.annotateLogs({ workspaceId, why, versions, bytes }),
        );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("shared folder: the store couldn't drop earlier versions").pipe(
          Effect.annotateLogs({ workspaceId, why, cause: String(cause) }),
        ),
      ),
    );

  return {
    /** How often the worker should call `aged`. */
    ageEvery: Math.min(keepFor, Duration.toMillis(AGE_SWEEP_EVERY)),
    /** Drops what was replaced longer than `keepFor` before `now`. */
    aged: (workspaceId: WorkspaceId, now: number) =>
      sweep(workspaceId, "age", new Set(), (replaced) => replaced < now - keepFor),
    /**
     * For `keep`: room for `wanted` more bytes, down to the target, sparing `spare` (what the job
     * keeps or logs). Nothing is dropped for a body larger than the whole store, or while the
     * room can't be counted.
     */
    roomFor:
      (workspaceId: WorkspaceId, spare: ReadonlyArray<string>) =>
      (wanted: number): Effect.Effect<void> =>
        wanted > bodies.maxBytes
          ? Effect.void
          : sweep(workspaceId, "room", new Set(spare), () => {
              const used = bodies.used(workspaceId);
              return used !== undefined && used + wanted > sweptDownTo;
            }),
  };
};
