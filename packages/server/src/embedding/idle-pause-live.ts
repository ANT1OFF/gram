import { HostId, type Thread, type ThreadId } from "@gram/contracts";
import { hostServes } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import type { RemoteHostsShape } from "../host/remote-hosts.ts";
import { UPKEEP_FRESH_MS } from "../host/status-check.ts";
import { reservedSeats } from "../orchestration/worker-packing.ts";
import type { IdleSpan, MachineKind, ResumeTiming } from "./idle-measure.ts";
import {
  followPause,
  openPause,
  type PauseLook,
  type PauseStreak,
  pauseWokenBy,
  streakAfter,
  PAUSE_AGAIN_MS,
  PAUSE_NOT_OFFERED_MS,
  type PauseAnswer,
  pauseAnswerOf,
  pauseDecision,
  type PauseRecord,
  wokeFromPause,
} from "./idle-pause.ts";
import type { OnDemandHosts } from "./on-demand.ts";
import type { RelayedMachine } from "./signed-in-pause.ts";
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

/** One worker machine at a sample, as the pauser reads it (`pauseCandidateOf`). */
export interface PauseCandidate {
  readonly id: string;
  readonly name: string;
  readonly owner: string | undefined;
  /** The signed-in server a relayed one is from, and the sign-in there. */
  readonly via?: string | undefined;
  readonly viaAccount?: string | undefined;
  readonly kind: MachineKind;
  readonly online: boolean;
  /** Its id and since when it is online: another run of the machine is another incarnation. */
  readonly incarnation: string;
  /** Its host readies an unforced stop with what runs detached on it too (`stop-detached`). */
  readonly hostPauses: boolean;
  readonly span: IdleSpan | undefined;
  readonly atWork: ReadonlyArray<{ readonly worker: boolean; readonly shared?: boolean }>;
  readonly nextWakeAt: number | undefined;
  /** Work its threads owe it (a queued message, a wake past due), and since when, epoch ms. */
  readonly owedSince: number | undefined;
  /** The threads that owe it that work. */
  readonly owing: ReadonlyArray<ThreadId>;
}

/** What `pauseCandidateOf` reads of one thread on the machine, still at work. */
export interface CandidateThread {
  readonly thread: Pick<Thread, "id" | "spawnedBy">;
  /** Its armed wakes' due times. */
  readonly wakesAt: ReadonlyArray<number>;
  /** Its queued items' ids, and when each was first seen queued (`queuedSince`). */
  readonly queued: ReadonlyArray<string>;
}

/**
 * A machine's candidate at a sample from its threads still at work: whether each is a worker, and
 * one placed to be shared; its soonest wake; and the work it is owed, a wake past due or a queued
 * item, since the earliest of them (`firstQueued`, when each queued item was first seen).
 */
export const pauseCandidateOf = (
  machine: {
    readonly id: string;
    readonly name: string;
    readonly owner?: string | undefined;
    readonly via?: string | undefined;
    readonly viaAccount?: string | undefined;
    readonly onlineSince?: number | undefined;
  },
  kind: MachineKind,
  hostPauses: boolean,
  span: IdleSpan | undefined,
  threads: ReadonlyArray<CandidateThread>,
  firstQueued: (item: string) => number,
  now: number,
): PauseCandidate => {
  const due = threads.flatMap((each) => each.wakesAt);
  const owedAt: number[] = [];
  const owing: ThreadId[] = [];
  for (const each of threads) {
    const at = [
      ...each.wakesAt.filter((wake) => wake <= now),
      ...each.queued.map((item) => firstQueued(item)),
    ];
    if (at.length === 0) continue;
    owedAt.push(Math.min(...at));
    owing.push(each.thread.id);
  }
  const placement = (thread: CandidateThread["thread"]) => thread.spawnedBy?.placement;
  return {
    id: machine.id,
    name: machine.name,
    owner: machine.owner,
    via: machine.via,
    viaAccount: machine.viaAccount,
    kind,
    online: machine.onlineSince !== undefined,
    incarnation: `${machine.id}@${machine.onlineSince ?? "away"}`,
    hostPauses,
    span,
    atWork: threads.map(({ thread }) => ({
      worker: thread.spawnedBy !== undefined,
      shared:
        placement(thread)?.shared === true ||
        placement(thread)?.packing === "shared" ||
        placement(thread)?.packing === "named",
    })),
    nextWakeAt: due.length === 0 ? undefined : Math.min(...due),
    owedSince: owedAt.length === 0 ? undefined : Math.min(...owedAt),
    owing,
  };
};

/**
 * When each queued item was first seen, across samples (this server keeps no time an item was
 * queued at): `since` reads an item seen in this pass, `endPass` forgets those no pass saw since.
 */
export const makeFirstSeen = () => {
  const first = new Map<string, number>();
  const seen = new Set<string>();
  return {
    since: (item: string, now: number): number => {
      seen.add(item);
      const at = first.get(item) ?? now;
      first.set(item, at);
      return at;
    },
    endPass: (): void => {
      for (const item of first.keys()) if (!seen.has(item)) first.delete(item);
      seen.clear();
    },
  };
};

/** Whether a machine's host, connected now, counts what runs detached on it (`stop-detached`). */
export const hostPausesOn = (
  remote: Pick<RemoteHostsShape, "connection">,
  id: string,
): Effect.Effect<boolean> =>
  remote.connection(HostId.make(id)).pipe(
    Effect.map((connection) => hostServes(connection.hello, "stop-detached")),
    Effect.orElseSucceed(() => false),
  );

/** How long work may wait on an offline machine with nothing wanting it before it is asked back. */
export const ASK_BACK_AFTER_MS = 30_000;

/**
 * Whether to want a machine back for the work its threads owe it: a hosted one that is away, that
 * nothing wants, and that has owed it for `ASK_BACK_AFTER_MS`. Whatever took it away, a pause
 * answered or not, a wake that gave up or a record long gone, work owed it is what asks. A relayed
 * one is asked back only from a pause of ours (`paused`).
 */
export const asksBack = (
  candidate: PauseCandidate,
  wanted: boolean,
  now: number,
  paused = false,
): boolean =>
  (candidate.kind === "hosted" || paused) &&
  !candidate.online &&
  !wanted &&
  candidate.owing.length > 0 &&
  candidate.owedSince !== undefined &&
  now - candidate.owedSince >= ASK_BACK_AFTER_MS;

/** Where the pauser keeps its pauses: the measurement file's (`IdleMeasureLive`). */
export interface PauseStore {
  readonly get: () => ReadonlyArray<PauseRecord>;
  readonly set: (pauses: ReadonlyArray<PauseRecord>) => Effect.Effect<void>;
}

/**
 * Asks each candidate paused that `pauseDecision` lets go, one at a time (`consider`, at each
 * sample), its streak of samples passing every gate kept per machine (`streakAfter`), and follows
 * each pause asked: whether its machine went away or stayed past its settling time (`follow`,
 * every second), whether it came back, and its wake (`woke`, a cold wake from the measurement's
 * own records, `pauseWokenBy`). A hosted machine away that its threads owe work and nothing wants
 * is asked back (`askBack`, `asksBack`), paused by it or not, and a pause's wake is counted lost if
 * nothing wants it `LOST_WAKE_MS` on. With no provider, it asks no pause. A relayed machine is
 * paused through its signed-in server (`askRelayed`), and one that stayed though its pause was
 * accepted takes work again (`stayed`).
 */
export const makeIdlePauser = (deps: {
  readonly hosts: OnDemandHosts | undefined;
  readonly remote: Pick<RemoteHostsShape, "stops" | "moves" | "list">;
  readonly store: PauseStore;
  readonly ask?: typeof askPause;
  /** Pauses a relayed machine (`pauseRelayed`); absent where there is no app to ask. */
  readonly askRelayed?: ((machine: RelayedMachine) => Effect.Effect<PauseAnswer>) | undefined;
  /** A machine whose accepted pause never took it away: its stop is taken back. */
  readonly stayed?: (id: HostId) => Effect.Effect<void>;
  /** Wants a paused machine back, for work owed it that wants it no other way. */
  readonly askBack?: (id: HostId, owing: ReadonlyArray<ThreadId>) => Effect.Effect<void>;
  readonly now?: () => number;
}) => {
  const now = deps.now ?? Date.now;
  const ask = deps.ask ?? askPause;
  const againAt = new Map<string, number>();
  const streaks = new Map<string, PauseStreak>();
  const notOfferedUntil = new Map<string, number>();
  const asking = (candidate: PauseCandidate): Effect.Effect<PauseAnswer> | undefined => {
    const { id, name, owner, via } = candidate;
    if (via !== undefined)
      return deps.askRelayed?.({ id, name, via, account: candidate.viaAccount });
    return deps.hosts === undefined || owner === undefined
      ? undefined
      : ask(deps.hosts, { owner, name });
  };
  const update = (
    find: (pauses: ReadonlyArray<PauseRecord>) => PauseRecord | undefined,
    change: (pause: PauseRecord) => PauseRecord | undefined,
  ) => {
    const pauses = deps.store.get();
    const found = find(pauses);
    const next = found === undefined ? undefined : change(found);
    if (found === undefined || next === undefined) return Effect.void;
    return deps.store.set(pauses.map((each) => (each === found ? next : each)));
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
      for (const each of streaks.keys())
        if (!candidates.some((candidate) => candidate.id === each)) streaks.delete(each);
      for (const candidate of candidates) {
        const at = now();
        const id = HostId.make(candidate.id);
        const open = openPause(deps.store.get(), candidate.name);
        if (open?.pausedAt !== undefined) {
          const wanted = deps.remote.stops.wanted(id);
          yield* update(
            (pauses) => openPause(pauses, candidate.name),
            (pause) =>
              followPause(
                pause,
                { online: candidate.online, readied: true, wanted, owedSince: candidate.owedSince },
                at,
              ),
          );
        }
        const paused = open?.pausedAt !== undefined;
        if (asksBack(candidate, deps.remote.stops.wanted(id), at, paused))
          yield* deps.askBack?.(id, candidate.owing) ?? Effect.void;
        const look: PauseLook = {
          kind: candidate.kind,
          incarnation: candidate.incarnation,
          hostPauses: candidate.hostPauses,
          span: candidate.span,
          atWork: candidate.atWork,
          reserved: reservedSeats(candidate.name).length > 0,
          marked: marked(candidate.id),
          nextWakeAt: candidate.nextWakeAt,
          againAt: againAt.get(candidate.id),
        };
        const streak = candidate.online
          ? streakAfter(streaks.get(candidate.id), look, at)
          : undefined;
        if (streak === undefined) streaks.delete(candidate.id);
        else streaks.set(candidate.id, streak);
        const pausing = asking(candidate);
        if (pausing === undefined) continue;
        const provider = candidate.via ?? "";
        if (
          openPause(deps.store.get(), candidate.name) !== undefined ||
          at < (notOfferedUntil.get(provider) ?? 0)
        )
          continue;
        if (!pauseDecision(look, streak, at).pause) continue;
        againAt.set(candidate.id, at + PAUSE_AGAIN_MS);
        streaks.delete(candidate.id);
        const answer = yield* pausing;
        if (answer.kind === "notOffered")
          notOfferedUntil.set(provider, now() + PAUSE_NOT_OFFERED_MS);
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
      deps.remote.list(undefined, UPKEEP_FRESH_MS),
      (machine) => {
        const id = HostId.make(machine.id);
        let stayed = false;
        return update(
          (pauses) => openPause(pauses, machine.name),
          (pause) => {
            const next = followPause(
              pause,
              {
                online: machine.onlineSince !== undefined,
                readied: (deps.remote.stops.stoppedAt(id) ?? -1) >= pause.askedAt,
                wanted: true,
                owedSince: undefined,
              },
              at,
            );
            stayed = next?.keptAt !== undefined && machine.via !== undefined;
            return next;
          },
        ).pipe(
          Effect.andThen(
            Effect.suspend(() => (stayed ? (deps.stayed?.(id) ?? Effect.void) : Effect.void)),
          ),
        );
      },
      { discard: true },
    );
  });

  const woke = (machineId: string, timing: ResumeTiming) =>
    update(
      (pauses) => pauseWokenBy(pauses, timing),
      (pause) =>
        wokeFromPause(
          pause,
          timing,
          Object.keys(deps.remote.stops.blocks(HostId.make(machineId))).length,
        ),
    );

  return { consider, follow, woke };
};
