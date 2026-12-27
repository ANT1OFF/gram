import { HostId } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import { UPKEEP_FRESH_MS } from "../host/status-check.ts";
import {
  parseMachineStatus,
  providerWordOf,
  sentOf,
  settledSince,
  type StartsSent,
} from "./signed-in-calls.ts";
import type { WorkerMachinePortShape } from "./signed-in-port.ts";
import type { ProvidedMachine } from "./worker-machines.ts";
import { isNotFound, type OwedStop, RECLAIMED_AFTER_MISSES } from "./worker-machine-stops.ts";

/**
 * Whether a relayed machine was registered before the sign-in it was asked under was kept: what a
 * server answers of it may be about another sign-in's, so it is never forgotten on a "no such
 * machine" (`forgetReclaimed`, a give-back's stop).
 */
export const isLegacyRelayed = (
  machine:
    | { readonly via?: string | undefined; readonly viaAccount?: string | undefined }
    | undefined,
) => machine?.via !== undefined && machine.viaAccount === undefined;

/** How often offline relayed machines are asked after, to forget one the server reclaimed. */
export const RECLAIMED_EVERY = Duration.minutes(10);

/**
 * How often one at rest for `RESTED_AFTER` is asked after. Work here that wants it asks for itself
 * (`wakeSignedIn`), and each ask can wake a hosted server that sleeps, or keep it awake.
 */
export const RESTED_ASKED_EVERY = Duration.hours(12);

/** How long one is at rest before it is asked after rarely: its server may start it again itself. */
export const RESTED_AFTER = Duration.hours(1);

/**
 * Each machine at rest, by id: since when it is stopped or failed (its server's `since`, or when
 * that was first heard) or, for a legacy one, not known (`unknown`), and when that was last
 * answered (`at`). It ends with the next start of its name (`starts`, as `StartsSent` counts them).
 */
export type AtRest = Map<string, Rest>;

type Rest = {
  readonly since: number;
  readonly at: number;
  readonly starts: number;
  readonly unknown: boolean;
};

const askedRarely = (rest: Rest, now: number) =>
  rest.at - rest.since >= Duration.toMillis(RESTED_AFTER) &&
  now - rest.at < Duration.toMillis(RESTED_ASKED_EVERY);

/**
 * Forgets each relayed worker machine that is offline and that its server answers it doesn't know
 * (`…/status` 404 `not_found`, `RECLAIMED_AFTER_MISSES` passes in a row): reclaimed there once
 * released, or removed. Online ones aren't asked, and with `atRest`, one at rest
 * is asked rarely (`RESTED_ASKED_EVERY`), and none while nothing here uses its server (`ifHeld`):
 * a later pass asks. Nothing else forgets one a server started.
 */
export const forgetReclaimed = (
  port: WorkerMachinePortShape,
  hosts: Pick<RemoteHostsShape, "remove" | "providerSaid"> & {
    readonly list: (tailscale?: undefined, freshMs?: number) => ReadonlyArray<ProvidedMachine>;
  },
  misses: Map<string, number> = new Map(),
  asleep?: Set<string>,
  sent?: StartsSent,
  atRest?: AtRest,
  now: () => number = Date.now,
) =>
  Effect.gen(function* () {
    for (const machine of hosts.list(undefined, UPKEEP_FRESH_MS)) {
      if (machine.via === undefined || machine.onDemand !== "worker") continue;
      if (machine.onlineSince !== undefined) {
        misses.delete(machine.id);
        asleep?.delete(machine.name);
        atRest?.delete(machine.id);
        continue;
      }
      const before = sentOf(sent, machine.name);
      const last = atRest?.get(machine.id);
      const rest =
        last?.starts === before && (last.unknown || asleep?.has(machine.name) === true)
          ? last
          : undefined;
      if (rest !== undefined && askedRarely(rest, now())) continue;
      const restsSince = (unknown: boolean, since = rest?.since ?? now()) =>
        atRest?.set(machine.id, { since, at: now(), starts: before, unknown });
      const answered = yield* port.call(
        machine.via,
        "status",
        { name: machine.name },
        { account: machine.viaAccount, ifHeld: atRest !== undefined },
      );
      if (!settledSince(sent, machine.name, before)) continue;
      const status =
        answered.ok && answered.status < 300 ? parseMachineStatus(answered.body) : undefined;
      if (status !== undefined)
        hosts.providerSaid?.(HostId.make(machine.id), providerWordOf(status, Date.now()));
      const phase = status?.phase;
      if (phase !== undefined && phase !== "stopped" && phase !== "failed")
        asleep?.delete(machine.name);
      if (asleep !== undefined && (phase === "stopped" || phase === "failed")) {
        misses.delete(machine.id);
        restsSince(false, status?.since);
        if (!asleep.has(machine.name)) {
          asleep.add(machine.name);
          port.unrelay(machine.name);
          if (phase === "failed")
            yield* Effect.logWarning(
              "a worker machine failed there, and is not dialled until work here starts it again",
            ).pipe(Effect.annotateLogs({ machine: machine.name }));
        }
        continue;
      }
      if (!isNotFound(answered) || isLegacyRelayed(machine)) {
        misses.delete(machine.id);
        if (isNotFound(answered)) restsSince(true);
        else if (phase !== undefined) atRest?.delete(machine.id);
        continue;
      }
      atRest?.delete(machine.id);
      const missed = (misses.get(machine.id) ?? 0) + 1;
      if (missed < RECLAIMED_AFTER_MISSES) {
        misses.set(machine.id, missed);
        continue;
      }
      misses.delete(machine.id);
      port.unrelay(machine.name);
      hosts.remove(HostId.make(machine.id));
    }
  });

/**
 * Whether a machine of an owed stop's name is registered here (`settleOwedStops`' `claimed`):
 * under that stop's own sign-in it is the release pass's now; under another, or where whose
 * either is isn't known, the stop is kept and not sent, since it might end that other machine. A
 * start on its way keeps it too (`startingNow`).
 */
export const claimedHere =
  (hosts: Pick<RemoteHostsShape, "list">) =>
  (name: string, origin: string, stop: OwedStop): boolean | "other" => {
    const holders = hosts
      .list(undefined, UPKEEP_FRESH_MS)
      .filter((machine) => machine.name === name && machine.via === origin);
    if (holders.length === 0) return false;
    return stop.legacy !== true &&
      holders.some(
        (machine) => machine.viaAccount !== undefined && machine.viaAccount === stop.account,
      )
      ? true
      : "other";
  };
