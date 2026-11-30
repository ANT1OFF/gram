import { HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import { reservedSeats } from "../orchestration/worker-packing.ts";
import type { IdleSpan, MachineKind, ResumeTiming } from "./idle-measure.ts";
import {
  followPause,
  openPause,
  PAUSE_AGAIN_MS,
  PAUSE_NOT_OFFERED_MS,
  type PauseAnswer,
  pauseAnswerOf,
  pauseDecision,
  type PauseRecord,
  wokeFromPause,
} from "./idle-pause.ts";
import type { OnDemandHosts } from "./on-demand.ts";
import { callOutside } from "./outside.ts";

/** Asks the provider to pause a worker machine (`POST /hosts/pause`), and what it answered. */
export const askPause = (
  hosts: OnDemandHosts,
  machine: { readonly owner: string; readonly name: string },
): Effect.Effect<PauseAnswer> =>
  callOutside("host provider", hosts.provider, {
    method: "POST",
    path: "/hosts/pause",
    json: { kind: "worker", owner: machine.owner, name: machine.name, reason: "idle" },
    accept: [400, 403, 404, 409, 429, 503],
    timeoutMs: 30_000,
  }).pipe(
    Effect.flatMap((response) =>
      Effect.promise(() =>
        response
          .json()
          .catch(() => undefined)
          .then((body: unknown) => pauseAnswerOf(response.status, body)),
      ),
    ),
    Effect.catch(() => Effect.succeed<PauseAnswer>({ kind: "failed" })),
  );

/** One worker machine at a sample, as the pauser reads it (`IdleMeasureLive`). */
export interface PauseCandidate {
  readonly id: string;
  readonly name: string;
  readonly owner: string | undefined;
  readonly kind: MachineKind;
  readonly online: boolean;
  readonly span: IdleSpan | undefined;
  readonly atWork: ReadonlyArray<{ readonly worker: boolean }>;
  readonly nextWakeAt: number | undefined;
  /** Work its threads owe it now (a queued message, a wake past due), and since when at the least. */
  readonly owedSince: number | undefined;
}

/** Where the pauser keeps its pauses: the measurement file's (`IdleMeasureLive`). */
export interface PauseStore {
  readonly get: () => ReadonlyArray<PauseRecord>;
  readonly set: (pauses: ReadonlyArray<PauseRecord>) => Effect.Effect<void>;
}

/**
 * Asks each candidate paused that `pauseDecision` lets go, one at a time (`consider`, at each
 * sample), and follows each pause asked: whether its machine went away or stayed past its settling
 * time (`follow`, every second), whether work it owed went unasked for, and its wake (`woke`, a
 * cold wake from the measurement's own records, taken only once the machine was paused before
 * it). With no provider, it asks nothing.
 */
export const makeIdlePauser = (deps: {
  readonly hosts: OnDemandHosts | undefined;
  readonly remote: Pick<RemoteHostsShape, "stops" | "moves" | "list">;
  readonly store: PauseStore;
  readonly ask?: typeof askPause;
  readonly now?: () => number;
}) => {
  const now = deps.now ?? Date.now;
  const ask = deps.ask ?? askPause;
  const againAt = new Map<string, number>();
  let notOfferedUntil = 0;
  const update = (machine: string, change: (pause: PauseRecord) => PauseRecord | undefined) => {
    const pauses = deps.store.get();
    const open = openPause(pauses, machine);
    const next = open === undefined ? undefined : change(open);
    if (open === undefined || next === undefined) return Effect.void;
    return deps.store.set(pauses.map((each) => (each === open ? next : each)));
  };
  const marked = (id: string) => {
    const hostId = HostId.make(id);
    const { stops, moves } = deps.remote;
    return (
      stops.wanted(hostId) ||
      stops.holding(hostId) ||
      stops.owes(hostId) ||
      moves.of(hostId) !== undefined
    );
  };

  const consider = (candidates: ReadonlyArray<PauseCandidate>) =>
    Effect.gen(function* () {
      const hosts = deps.hosts;
      for (const candidate of candidates) {
        const at = now();
        const open = openPause(deps.store.get(), candidate.name);
        if (open !== undefined && open.pausedAt !== undefined)
          yield* update(candidate.name, (pause) =>
            followPause(
              pause,
              {
                online: candidate.online,
                readied: true,
                wanted: deps.remote.stops.wanted(HostId.make(candidate.id)),
                owedSince: candidate.owedSince,
              },
              at,
            ),
          );
        if (hosts === undefined || candidate.owner === undefined || !candidate.online) continue;
        if (open !== undefined || at < notOfferedUntil) continue;
        const decision = pauseDecision(
          {
            kind: candidate.kind,
            span: candidate.span,
            atWork: candidate.atWork,
            reserved: reservedSeats(candidate.name).length > 0,
            marked: marked(candidate.id),
            nextWakeAt: candidate.nextWakeAt,
            againAt: againAt.get(candidate.id),
          },
          at,
        );
        if (!decision.pause) continue;
        againAt.set(candidate.id, at + PAUSE_AGAIN_MS);
        const answer = yield* ask(hosts, { owner: candidate.owner, name: candidate.name });
        if (answer.kind === "notOffered") notOfferedUntil = now() + PAUSE_NOT_OFFERED_MS;
        yield* deps.store.set([
          ...deps.store.get(),
          {
            machine: candidate.name,
            askedAt: at,
            answer: answer.kind,
            ...(answer.kind === "refused" ? { code: answer.code } : {}),
          },
        ]);
        yield* Effect.logInfo("a worker machine was asked to pause while idle").pipe(
          Effect.annotateLogs({
            machine: candidate.name,
            answer: answer.kind,
            ...(answer.kind === "refused" ? { code: answer.code } : {}),
          }),
        );
      }
    });

  const follow = Effect.suspend(() => {
    const at = now();
    return Effect.forEach(
      deps.remote.list(),
      (machine) => {
        const open = openPause(deps.store.get(), machine.name);
        if (open === undefined || open.pausedAt !== undefined) return Effect.void;
        return update(machine.name, (pause) =>
          followPause(
            pause,
            {
              online: machine.onlineSince !== undefined,
              readied:
                (deps.remote.stops.stoppedAt(HostId.make(machine.id)) ?? -1) >= pause.askedAt,
              wanted: false,
              owedSince: undefined,
            },
            at,
          ),
        );
      },
      { discard: true },
    );
  });

  const woke = (machineId: string, timing: ResumeTiming) =>
    update(timing.machine, (pause) =>
      pause.pausedAt === undefined || timing.wakeAt < pause.pausedAt
        ? undefined
        : wokeFromPause(
            pause,
            timing,
            Object.keys(deps.remote.stops.blocks(HostId.make(machineId))).length,
          ),
    );

  return { consider, follow, woke };
};
