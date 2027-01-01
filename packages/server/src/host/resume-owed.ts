import { embeddingOn, type HostId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { resumeHost, type StopResumeDeps } from "./stop-resume.ts";

const OWED_SWEEP = "1 minute";
/**
 * How often a machine that owes nothing but has threads whose folders couldn't be put back is
 * resumed again: one put back by hand, or a fetch that failed for a while, is found then.
 */
export const BLOCKED_RETRY_MS = 10 * 60_000;
/** The first wait before threads at rest whose sessions didn't open are tried again, doubled up to the most. */
export const RESTED_RETRY_FIRST_MS = 60_000;
export const RESTED_RETRY_MOST_MS = 30 * 60_000;

/**
 * With the hosted features off, nothing outside this Gram starts or resumes its machines, so one
 * that dials in owing a resume (back on another disk, `StopMarks.owes`) is resumed here as soon as
 * it is online, one resume at a time: its sessions wait for that rather than open over folders
 * that aren't there. A resume that doesn't complete leaves it owed, and it is tried again at the
 * next change or sweep. An embedding provider that connects its own machines asks
 * (`POST /machines/stop/resume`). For a relayed worker, this Gram owns the threads and resumes them.
 */
export const resumeOwedMachines = (
  deps: StopResumeDeps & {
    readonly hosts: Pick<RemoteHostsShape, "watch">;
    readonly settings: Pick<ThreadStore["Service"], "getSettings">;
  },
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.gen(function* () {
    const run = yield* FiberSet.makeRuntime<never>();
    const going = new Set<HostId>();
    const triedBlocked = new Map<HostId, number>();
    const restedBackoff = new Map<HostId, { wait: number; next: number }>();
    const sweep = Effect.gen(function* () {
      const hosted = embeddingOn(yield* deps.settings.getSettings);
      for (const machine of deps.hosts.machines.list()) {
        const id = machine.id;
        if (machine.confirmedAt === undefined || going.has(id)) continue;
        const { stops } = deps.hosts;
        if (stops.resumeRunning(id)) continue;
        const at = yield* Clock.currentTimeMillis;
        const resting =
          stops.restedOf(id).length > 0 && !stops.owes(id) && stops.stoppedAt(id) === undefined;
        const providerResumes = hosted && machine.via === undefined;
        let onlyDelivery = false;
        if (providerResumes || !stops.owes(id)) {
          const backoff = restedBackoff.get(id);
          const restedDue = resting && (backoff === undefined || at >= backoff.next);
          const blockedDue =
            !providerResumes &&
            stops.anyBlocked(id) &&
            at - (triedBlocked.get(id) ?? 0) >= BLOCKED_RETRY_MS;
          onlyDelivery = !restedDue && !blockedDue;
          if (onlyDelivery && (!deps.carryOn || !stops.continuing(id).length)) continue;
          if (blockedDue) triedBlocked.set(id, at);
          if (restedDue) {
            const wait = Math.min(
              (backoff?.wait ?? RESTED_RETRY_FIRST_MS / 2) * 2,
              RESTED_RETRY_MOST_MS,
            );
            restedBackoff.set(id, { wait, next: at + wait });
          }
        }
        if (!resting) restedBackoff.delete(id);
        const online = yield* deps.hosts.connection(id).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!online) continue;
        if (onlyDelivery && deps.carryOn) {
          yield* deps.carryOn(stops.continuing(id), {
            stops,
            hostId: id,
            generation: stops.generation(id),
          });
          continue;
        }
        going.add(id);
        run(
          Effect.logInfo("a machine's threads are resumed by this Gram").pipe(
            Effect.annotateLogs({ hostId: id }),
            Effect.andThen(resumeHost(deps, id)),
            Effect.catchCause((cause) =>
              Effect.logWarning("a machine's resume didn't complete; it is tried again").pipe(
                Effect.annotateLogs({ hostId: id, reason: Cause.pretty(cause).slice(0, 300) }),
              ),
            ),
            Effect.ensuring(Effect.sync(() => going.delete(id))),
          ),
        );
      }
    }).pipe(Effect.catchCause(() => Effect.void));
    yield* Effect.acquireRelease(
      Effect.sync(() => deps.hosts.watch(() => void run(sweep))),
      (unwatch) => Effect.sync(unwatch),
    );
    yield* sweep.pipe(Effect.repeat(Schedule.spaced(OWED_SWEEP)), Effect.forkScoped);
  });
