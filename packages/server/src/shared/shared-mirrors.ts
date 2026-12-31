import type { HostId, WorkspaceId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import { keyOf, type SharedSideSeen } from "./copy-status.ts";

export const ROUND_DEADLINE = Duration.minutes(2);
const MAX_WAIT_MS = Duration.toMillis(Duration.minutes(15));

export const comparisonStep = (server: SharedSideSeen, host: SharedSideSeen) => {
  if (server.listing === undefined)
    return host.listing === undefined ? "both listings" : "server listing";
  return host.listing === undefined ? "host listing" : "planning transfers";
};

export interface RoundProgress {
  step: () => string;
  writes: number;
}

export const boundedRound = <A>(
  waits: Map<string, number>,
  hostId: HostId,
  workspaceId: WorkspaceId,
  run: (progress: RoundProgress) => Effect.Effect<A>,
) =>
  Effect.suspend(() => {
    const key = keyOf(hostId, workspaceId);
    const wait = waits.get(key) ?? Duration.toMillis(ROUND_DEADLINE);
    const progress: RoundProgress = { step: () => "round lock", writes: 0 };
    const deadline = Effect.gen(function* () {
      let intervals = 0;
      for (;;) {
        const before = progress.writes;
        yield* Effect.sleep(wait);
        intervals++;
        const stalled = before === progress.writes;
        yield* Effect.logWarning(
          stalled
            ? "shared folder: a comparison stalled"
            : "shared folder: a long transfer is still progressing",
        ).pipe(
          Effect.annotateLogs({
            hostId,
            workspaceId,
            step: progress.step(),
            waitedMs: intervals * wait,
          }),
        );
        if (stalled) {
          waits.set(key, Math.min(MAX_WAIT_MS, wait * 2));
          return { cut: false, unsent: undefined };
        }
      }
    });
    return Effect.raceFirst(run(progress), deadline);
  });

const AWAY_ROUNDS = 60;

export const sharedMirrors = (
  mirrored: Map<HostId, Set<WorkspaceId>>,
  every: Duration.Input,
  runRound: (
    progress: RoundProgress,
    hostId: HostId,
    workspaceId: WorkspaceId,
    kind?: { readonly flushUntil: number },
    until?: number,
  ) => Effect.Effect<
    | { readonly cut: boolean; readonly unsent: number | undefined; readonly completed?: boolean }
    | undefined
  >,
) => {
  const waits = new Map<string, number>();
  const left = new Map<string, { readonly hostId: HostId; readonly workspaceId: WorkspaceId }>();
  const round = (
    hostId: HostId,
    workspaceId: WorkspaceId,
    kind?: { readonly flushUntil: number },
    until?: number,
  ) =>
    boundedRound(waits, hostId, workspaceId, (progress) =>
      runRound(progress, hostId, workspaceId, kind, until).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (result?.completed) waits.delete(keyOf(hostId, workspaceId));
          }),
        ),
      ),
    );

  const mirror = (hostId: HostId, workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      let away = 0;
      let cut = false;
      while (away < AWAY_ROUNDS) {
        if (!cut) yield* Effect.sleep(every);
        const done = yield* round(hostId, workspaceId);
        away = done === undefined ? away + 1 : 0;
        cut = done?.cut === true;
      }
      waits.delete(keyOf(hostId, workspaceId));
      mirrored.get(hostId)?.delete(workspaceId);
      left.set(keyOf(hostId, workspaceId), { hostId, workspaceId });
      yield* Effect.logInfo("shared folder: stopped comparing an unavailable machine").pipe(
        Effect.annotateLogs({ hostId, workspaceId, away }),
      );
    });

  return Effect.gen(function* () {
    const mirrors = yield* FiberMap.make<string>();
    const keep = (hostId: HostId, workspaceId: WorkspaceId) =>
      Effect.gen(function* () {
        let set = mirrored.get(hostId);
        if (set === undefined) {
          set = new Set();
          mirrored.set(hostId, set);
        }
        set.add(workspaceId);
        left.delete(keyOf(hostId, workspaceId));
        yield* FiberMap.run(mirrors, keyOf(hostId, workspaceId), mirror(hostId, workspaceId), {
          onlyIfMissing: true,
        });
      });

    return {
      round,
      keep,
      comparing: (key: string) => FiberMap.hasUnsafe(mirrors, key),
      /** What it stopped comparing as the machine was away, and hasn't been asked for since. */
      stopped: () => [...left.values()],
    };
  });
};
