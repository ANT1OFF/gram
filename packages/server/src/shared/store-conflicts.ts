import type { HostId, WorkspaceId } from "@gram/contracts";
import { SHARED_FILES_MAX, SHARED_PART_BYTES } from "@gram/contracts/server";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { isSha256, type StoreBodies } from "./store-bodies.ts";
import type { SharedSide } from "./sync.ts";

const LOSER_WAIT = Duration.seconds(10);
const LOSER_TRIES = 8;
const FLUSH_POLL = Duration.millis(50);

export const failureKind = (cause: Cause.Cause<unknown>) => {
  let error = Cause.squash(cause);
  for (let depth = 0; depth < 8 && typeof error === "object" && error !== null; depth++) {
    if ("code" in error && typeof error.code === "string" && /^[A-Z_]{2,32}$/.test(error.code))
      return error.code;
    if (!("cause" in error) || error.cause === undefined) break;
    error = error.cause;
  }
  return error instanceof Error && /^[A-Za-z]{1,48}$/.test(error.name)
    ? error.name
    : "unknown error";
};

const missing = (size: number | undefined, reason: string) => ({
  staged: undefined,
  reason,
  size: size ?? 0,
});

export const stageConflicts = (bodies: StoreBodies) => {
  const putOff = new Map<string, number>();
  return (
    workspaceId: WorkspaceId,
    hostId: HostId,
    host: SharedSide,
    write: Parameters<SharedSide["write"]>[0],
    enough: () => boolean,
    size: number | undefined,
  ) =>
    Effect.gen(function* () {
      const flushWaiting = Effect.gen(function* () {
        while (!enough()) yield* Effect.sleep(FLUSH_POLL);
        return undefined;
      });

      const read = Effect.gen(function* () {
        if (!isSha256(write.ifMatch)) return missing(size, "invalid machine hash");
        const first = yield* host
          .read(write.path, 0, SHARED_PART_BYTES)
          .pipe(Effect.timeout(LOSER_WAIT), Effect.exit);
        if (first._tag === "Failure")
          return missing(size, `machine read failed: ${failureKind(first.cause)}`);
        if (first.value.sha256 !== write.ifMatch) return { changed: true as const };
        const got = yield* bodies
          .fetch(workspaceId, host, write.path, first.value, write.ifMatch, enough)
          .pipe(Effect.timeout(LOSER_WAIT), Effect.raceFirst(flushWaiting), Effect.exit);
        if (got._tag === "Failure")
          return missing(size, `staging failed: ${failureKind(got.cause)}`);
        if (got.value === undefined)
          return missing(
            size,
            enough() ? "flush interrupted staging" : "staging refused or file changed",
          );
        return { staged: got.value, size: first.value.size };
      });

      const key = JSON.stringify([workspaceId, hostId, write.path, write.ifMatch]);
      const loser = yield* read;
      if ("changed" in loser) {
        putOff.delete(key);
        return loser;
      }
      const tries = (putOff.get(key) ?? 0) + 1;
      if (loser.staged === undefined && isSha256(write.ifMatch) && tries < LOSER_TRIES) {
        if (!putOff.has(key) && putOff.size >= SHARED_FILES_MAX)
          return { ...loser, reason: `${loser.reason} (retry limit reached)` };
        putOff.set(key, tries);
        return yield* Effect.fail(new Error("the machine's version is kept before it is replaced"));
      }
      putOff.delete(key);
      return loser;
    });
};
