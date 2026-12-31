import {
  effectiveCheckout,
  type HostId,
  hostOf,
  type SavedDiff,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { checkoutsOf, type StopResumeDeps } from "./stop-prepare.ts";

export interface StopState {
  readonly id: HostId;
  readonly name: string;
  readonly online: boolean;
  /** When it was readied to stop, epoch ms; absent once it dialled in again. */
  readonly stoppedAt?: number;
  /** A thread waits for it to be started now. */
  readonly wanted: boolean;
  /**
   * Dialled in after a stop, or on another disk, and not yet resumed (`StopMarks.owes`), however
   * it was started: resume it (`POST /machines/stop/resume`), as its sessions wait for that.
   */
  readonly resuming?: boolean;
  /**
   * Threads whose session doesn't open on it, because a resume couldn't put their folders back
   * (`StopMarks.block`), each with why: what an embedder that started the machine says when it
   * runs but its threads can't use it. Not one that is closed or archived, which nobody opens.
   * Absent when there are none.
   */
  readonly blocked?: ReadonlyArray<{ readonly threadId: string; readonly reason: string }>;
  /** Its resume made no progress for too long (`StopMarks.stalled`), epoch ms since. */
  readonly stalledSince?: number;
}

/** Each joined machine: whether it is dialled in, readied to stop, and wanted. */
export const stopStatus = (
  deps: Pick<StopResumeDeps, "hosts" | "store">,
): Effect.Effect<ReadonlyArray<StopState>> =>
  Effect.flatMap(deps.store.listThreads, (threads) => {
    const open = new Set<string>(threads.filter(({ parked }) => !parked).map(({ id }) => id));
    return Effect.forEach(
      deps.hosts.machines.list().filter((machine) => machine.confirmedAt !== undefined),
      (machine) =>
        Effect.gen(function* () {
          const id = machine.id;
          const online = yield* deps.hosts.connection(id).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          const stoppedAt = deps.hosts.stops.stoppedAt(id);
          const blocked = Object.entries(deps.hosts.stops.blocks(id)).flatMap(
            ([threadId, reason]) => (open.has(threadId) ? [{ threadId, reason }] : []),
          );
          const stalledSince = deps.hosts.stops.stalled(id);
          return {
            id,
            name: machine.name,
            online,
            ...(stoppedAt === undefined ? {} : { stoppedAt }),
            wanted: deps.hosts.stops.wanted(id),
            ...(online && deps.hosts.stops.owes(id) ? { resuming: true } : {}),
            ...(blocked.length === 0 ? {} : { blocked }),
            ...(stalledSince === undefined ? {} : { stalledSince }),
          };
        }),
    );
  });

/**
 * The diff behind the thread's `savedWork`, as its machine last sent it (`StopMarks`): its main
 * folder's first. Undefined once this Gram restarted since, or when nothing was saved.
 */
export const savedDiffOf = (
  stops: Pick<RemoteHostsShape["stops"], "keptOf">,
  thread: Thread,
): SavedDiff | undefined => {
  const main = effectiveCheckout(thread);
  return checkoutsOf(thread)
    .toSorted((a, b) => Number(b.path === main.path) - Number(a.path === main.path))
    .flatMap((checkout) => {
      const id = hostOf(checkout);
      const saved = stops.keptOf(id, thread.id, checkout.path)?.saved;
      return saved === undefined ? [] : [saved];
    })[0];
};
