import { type HostId, InvalidState } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { WAKE_WAIT_MS } from "./budgets.ts";
import { DETACHED_GRACE_MS } from "./dial.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";

const WAKE_LOOK = "1 second";

/**
 * How far past its host's own grace (`DETACHED_GRACE_MS`) a machine without a connection must be
 * before it is taken as lost: the host checks its grace only between dials, which it spaces up to
 * half a minute apart, and a dial takes its own time to fail.
 */
export const LOST_MARGIN_MS = 60_000;
/** How long a machine must have been without a connection before `source: "gone"` is taken. */
export const GONE_AFTER_MS = DETACHED_GRACE_MS + LOST_MARGIN_MS;
const PROCESS_STARTED_AT = Date.now();

export interface MoveSourceDeps {
  readonly hosts: Pick<RemoteHostsShape, "connection" | "stops" | "states">;
  /** As `WorkerMoveDeps.goneAfterMs`. */
  readonly goneAfterMs?: number;
  /** As `WorkerMoveDeps.startedAt`. */
  readonly startedAt?: number;
  /** As `WorkerMoveDeps.wakeWithinMs`. */
  readonly wakeWithinMs?: number;
}

const refuse = (message: string) => new InvalidState({ message });
const cut = (text: string, max = 400) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const seenAway = new Map<HostId, number>();
const wokeInVain = new Set<HostId>();
const firstSeenAway = (id: HostId, now: number): number => {
  const seen = seenAway.get(id) ?? now;
  seenAway.set(id, seen);
  return seen;
};

/**
 * The machine a move leaves, as the move asks after it: whether it is stopped with its disk kept
 * (`asleep`), why it isn't lost yet (`notGone`: a machine is lost only when Gram has seen it
 * without a connection past its host's grace, counted from this Gram's start at the earliest, and
 * never while it is only stopped), and its connection once it is started for a live move (`wake`).
 */
export const makeMoveSource = (deps: MoveSourceDeps) => {
  const asleep = (id: HostId) => {
    const phase = deps.hosts.states().find((each) => each.id === id)?.provider?.phase;
    return (
      deps.hosts.stops.stoppedAt(id) !== undefined || phase === "stopped" || phase === "starting"
    );
  };

  const notGone = (from: HostId, name: string, connected: boolean) =>
    Effect.gen(function* () {
      if (connected) {
        seenAway.delete(from);
        wokeInVain.delete(from);
        return `${name} is connected, so it isn't lost: move the worker without lost, and its work is kept as it is now.`;
      }
      if (asleep(from) && !wokeInVain.has(from))
        return `${name} is stopped with its disk kept, so it isn't lost: move the worker without lost, and the machine is started for the move.`;
      const now = yield* Clock.currentTimeMillis;
      const left = Math.max(
        deps.hosts.stops.lastThere(from) ?? firstSeenAway(from, now),
        deps.startedAt ?? PROCESS_STARTED_AT,
      );
      const grace = deps.goneAfterMs ?? GONE_AFTER_MS;
      if (now - left >= grace) return undefined;
      const minutes = Math.ceil(grace / 60_000);
      const seconds = Math.ceil((grace - (now - left)) / 1000);
      return `${name} hasn't been without a connection for ${minutes} minute${minutes === 1 ? "" : "s"} as far as this Gram knows (since it dropped, or since this Gram started), and its host keeps a session about that long without one. Move it as lost in ${seconds} second${seconds === 1 ? "" : "s"}, if it isn't back by then.`;
    });

  const wake = (from: HostId, name: string) => {
    const within = deps.wakeWithinMs ?? WAKE_WAIT_MS;
    const minutes = Math.ceil(within / 60_000);
    return deps.hosts.stops
      .wanting(
        from,
        deps.hosts.connection(from).pipe(Effect.retry({ schedule: Schedule.spaced(WAKE_LOOK) })),
      )
      .pipe(
        Effect.timeoutOrElse({
          duration: within,
          orElse: () =>
            Effect.sync(() => void wokeInVain.add(from)).pipe(
              Effect.andThen(
                Effect.fail(
                  refuse(
                    `${name}, the machine it runs on, is stopped and wasn't started within ${minutes} minute${minutes === 1 ? "" : "s"}. Move it again once it is back; if it doesn't come back, move it with lost.`,
                  ),
                ),
              ),
            ),
        }),
        Effect.mapError((error) =>
          error instanceof InvalidState
            ? error
            : refuse(`${name} can't be reached: ${cut(error.message)}`),
        ),
      );
  };

  return { asleep, notGone, wake };
};
