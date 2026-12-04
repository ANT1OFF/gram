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
/** How long the store keeps what an archive took out of the folder, so it can be restored. */
export const SHARED_ARCHIVE_KEEP_FOR = Duration.days(30);
const AGE_SWEEP_EVERY = Duration.hours(1);

/**
 * What no sweep may drop besides the log's latest entries, asked of the store for every body
 * before it goes: nothing at all until the folder has been listed since the store started, and
 * never a body the last listing saw on disk or that work under way holds.
 */
export interface SweepGuard {
  /** Whether the folder has been listed since the store started. */
  readonly listed: (workspaceId: WorkspaceId) => boolean;
  /** Whether `sha256` is on disk as last listed, or held by a job or a tool's call under way. */
  readonly holds: (workspaceId: WorkspaceId, sha256: string) => boolean;
}

/**
 * The `SweepGuard` a store keeps: `onDisk` holds, by workspace, the hashes its last listing of the
 * folder found, set by each listing before it keeps or drops anything; `holding` holds hashes for
 * work under way until what it answers is run.
 */
export const sweepHolds = () => {
  const onDisk = new Map<WorkspaceId, ReadonlySet<string>>();
  const heldByWork = new Map<WorkspaceId, Map<string, number>>();
  const holding = (workspaceId: WorkspaceId, sha256s: ReadonlyArray<string>) => {
    let held = heldByWork.get(workspaceId);
    if (held === undefined) {
      held = new Map();
      heldByWork.set(workspaceId, held);
    }
    for (const sha256 of sha256s) held.set(sha256, (held.get(sha256) ?? 0) + 1);
    const mine = held;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      for (const sha256 of sha256s) {
        const left = (mine.get(sha256) ?? 1) - 1;
        if (left > 0) mine.set(sha256, left);
        else mine.delete(sha256);
      }
    };
  };
  return {
    onDisk,
    holding,
    listed: (workspaceId: WorkspaceId) => onDisk.has(workspaceId),
    holds: (workspaceId: WorkspaceId, sha256: string) =>
      onDisk.get(workspaceId)?.has(sha256) === true ||
      heldByWork.get(workspaceId)?.has(sha256) === true,
  } satisfies SweepGuard & Record<string, unknown>;
};

/**
 * How the store makes room and ages out what it keeps: it drops earlier versions' bodies, those
 * replaced longest ago first (what an archive took out counting as replaced as much later as it is
 * kept longer), and never a body any path's latest entry names, whatever its kept mark, nor one
 * `guard` holds. It marks the log before removing a body, and chooses by what is on disk, so a
 * removal cut off after the mark is finished by the next sweep; one whose mark was lost is
 * repaired by `aged`. A sweep for room goes down to `SHARED_CLEAR_SHARE` of the ceiling, so the
 * next bodies fit without another. It runs in the workspace's one store worker, so it never races
 * a body being kept.
 */
export const storeSweep = (
  log: SharedLog,
  bodies: StoreBodies,
  guard: SweepGuard,
  keepForInput: Duration.Input = SHARED_STORE_KEEP_FOR,
  archiveKeepForInput: Duration.Input = SHARED_ARCHIVE_KEEP_FOR,
) => {
  const keepFor = Duration.toMillis(Duration.fromInputUnsafe(keepForInput));
  const archivedLonger = Math.max(
    0,
    Duration.toMillis(Duration.fromInputUnsafe(archiveKeepForInput)) - keepFor,
  );
  const sweptDownTo = Math.floor(bodies.maxBytes * SHARED_CLEAR_SHARE);

  const sweep = (
    workspaceId: WorkspaceId,
    why: "room" | "age",
    more: (replaced: number) => boolean,
  ) =>
    Effect.gen(function* () {
      if (!guard.listed(workspaceId)) return;
      const earlier = yield* log.earlier(workspaceId, archivedLonger);
      const present = yield* Effect.tryPromise(() => bodies.present(workspaceId));
      let versions = 0;
      let bytes = 0;
      for (const body of earlier) {
        if (!present.has(body.sha256) || guard.holds(workspaceId, body.sha256)) continue;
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

  const repair = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const partials = yield* Effect.tryPromise(() => bodies.clearPartials(workspaceId));
      if (partials > 0)
        yield* Effect.logInfo("shared folder: the store removed copies cut off before kept").pipe(
          Effect.annotateLogs({ workspaceId, partials }),
        );
      const claimed = yield* log.claimed(workspaceId);
      const present = yield* Effect.tryPromise(() => bodies.present(workspaceId));
      const missing = claimed.filter((sha256) => !present.has(sha256));
      if (missing.length === 0) return;
      yield* log.dropped(workspaceId, missing);
      yield* Effect.logWarning("shared folder: the log claimed bodies the store lacks").pipe(
        Effect.annotateLogs({ workspaceId, versions: missing.length }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "shared folder: the store couldn't check its bodies against the log",
        ).pipe(Effect.annotateLogs({ workspaceId, cause: String(cause) })),
      ),
    );

  return {
    /** How often the worker should call `aged`. */
    ageEvery: Math.min(keepFor, Duration.toMillis(AGE_SWEEP_EVERY)),
    /**
     * Drops what was replaced longer than `keepFor` before `now`, after removing copies a crash cut
     * off and marking not kept any body the log claims but the store lacks (a removal that landed
     * when the log's mark didn't).
     */
    aged: (workspaceId: WorkspaceId, now: number) =>
      repair(workspaceId).pipe(
        Effect.andThen(sweep(workspaceId, "age", (replaced) => replaced < now - keepFor)),
      ),
    /**
     * For `keep`: room for `wanted` more bytes, down to the target. Nothing is dropped for a body
     * larger than the whole store, or while the room can't be counted.
     */
    roomFor:
      (workspaceId: WorkspaceId) =>
      (wanted: number): Effect.Effect<void> =>
        wanted > bodies.maxBytes
          ? Effect.void
          : sweep(workspaceId, "room", () => {
              const used = bodies.used(workspaceId);
              return used !== undefined && used + wanted > sweptDownTo;
            }),
  };
};
