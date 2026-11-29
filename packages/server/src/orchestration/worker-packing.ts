import {
  effectiveCheckout,
  hostOf,
  type OrchestratorCharter,
  type Thread,
  type ThreadId,
  type WorkerLedgerEntry,
  WORKERS_PER_MACHINE_MAX,
  type WorkerPacking,
  workerPackingOf,
  workersPerMachineOf,
} from "@gram/contracts";
import {
  type PackingPick,
  packingCap,
  type WorkerPackingAllowance,
} from "@gram/contracts/worker-packing-allowance";
import { WORKER_MACHINE_PICKS, type WorkerMachinePick } from "../embedding/worker-machines.ts";
import type { ProvidedWorkerMachine, SeatRefusal } from "../embedding/worker-seats.ts";
import { compactWorkerRow } from "./ledger.ts";

type Placed = Pick<
  Thread,
  "id" | "title" | "checkout" | "currentCheckout" | "spawnedBy" | "parked"
>;

/**
 * How tightly an orchestrator's workers are packed onto its hosted machines
 * (docs/EMBEDDING.md, "Several workers on one machine"): which workers count against a machine's
 * cap, which machines a `shared` spawn may join, and the seats spawns under way hold so a burst
 * fills one machine instead of starting several.
 */

/** How long a spawn's seat is held for it before its worker exists: past a card left unanswered. */
export const SEAT_HOLD_MS = 10 * 60_000;

/**
 * The seats spawns under way hold, by machine name. A spawn takes one as it resolves where it
 * goes, before any approval card, and lets it go once its worker exists or it failed; one never
 * let go (a card denied) runs out after `SEAT_HOLD_MS`.
 */
export const makeSeatHolds = (now: () => number = Date.now) => {
  const held = new Map<string, Map<string, { until: number; readonly owners: Set<string> }>>();
  const live = (machine: string) => {
    const seats = held.get(machine) ?? new Map<string, { until: number; owners: Set<string> }>();
    for (const [seat, hold] of seats) if (hold.until <= now()) seats.delete(seat);
    if (seats.size === 0) held.delete(machine);
    else held.set(machine, seats);
    return seats;
  };
  const holds = {
    /**
     * Holds `seat` for `owner`: the try that holds it. Two tries of one request hold the same
     * seat, each as itself, and the seat stays held until the last of them lets go.
     */
    hold: (machine: string, seat: string, forMs: number = SEAT_HOLD_MS, owner = "") => {
      const seats = live(machine);
      const before = seats.get(seat);
      const owners = before?.owners ?? new Set<string>();
      owners.add(owner);
      seats.set(seat, { until: now() + forMs, owners });
      held.set(machine, seats);
    },
    /**
     * Lets go of `owner`'s hold on `seat`, and of any taken in nobody's name for it (the
     * folder's making). Whether the seat is still held by another try afterwards.
     */
    release: (machine: string, seat: string, owner = ""): boolean => {
      const seats = held.get(machine);
      const hold = seats?.get(seat);
      if (seats === undefined || hold === undefined) return false;
      hold.owners.delete(owner);
      hold.owners.delete("");
      if (hold.owners.size > 0) return true;
      seats.delete(seat);
      if (seats.size === 0) held.delete(machine);
      return false;
    },
    on: (machine: string): ReadonlyArray<string> => [...live(machine).keys()],
    /** The machines that hold a seat and nothing else knows of yet: ones still being asked for. */
    machines: (): ReadonlyArray<string> => [...held.keys()].filter((name) => live(name).size > 0),
  };
  everyHolds.add(holds);
  return holds;
};

const everyHolds = new Set<{ readonly on: (machine: string) => ReadonlyArray<string> }>();

/**
 * The seats spawns and moves under way hold on a machine, across every planner of this process:
 * a worker on its way there has no thread on the machine yet, so the release pass reads these to
 * keep the machine, and its seat, until the worker is placed or its try is over.
 */
export const reservedSeats = (machine: string): ReadonlyArray<string> =>
  [...everyHolds].flatMap((holds) => holds.on(machine));
export type SeatHolds = ReturnType<typeof makeSeatHolds>;

const releasing = new Map<string, Promise<void>>();

/**
 * Keeps a machine's release and a worker on its way there apart. The release pass begins a
 * release only while no spawn holds a seat on the machine (`begin`, checked and marked in one
 * step), and a spawn waits out a release already on its way (`settled`) before it makes its
 * folder there; the pass takes back a release that a spawn reserved against while it was being
 * sent (`reservedNow`). So no release is sent after a reservation, and none sent before one is
 * left standing.
 */
export const releaseFence = {
  begin: (
    machine: string,
  ): { readonly reservedNow: () => boolean; readonly done: () => void } | undefined => {
    if (reservedSeats(machine).length > 0) return undefined;
    const settle: { now?: () => void } = {};
    const sent = new Promise<void>((resolve) => {
      settle.now = resolve;
    });
    releasing.set(machine, sent);
    return {
      reservedNow: () => reservedSeats(machine).length > 0,
      done: () => {
        if (releasing.get(machine) === sent) releasing.delete(machine);
        settle.now?.();
      },
    };
  },
  settled: (machine: string): Promise<void> => releasing.get(machine) ?? Promise.resolve(),
};

/**
 * Who is on a machine: every open thread whose folder is on it, whichever orchestrator's worker
 * it is, and one that is no orchestrator's any more (a worker detached from its workspace still
 * runs there). A parked one has given its place up, and is decided again as it comes back
 * (`worker-admission.ts`, `reviving`); one archived with something still going on in its session
 * (`busy`) keeps its place until that ends. Of these, the resting don't count against the cap
 * (`countedOnMachine`).
 */
export const workersOnMachine = <T extends Placed>(
  threads: ReadonlyArray<T>,
  machineId: string,
  busy: ReadonlySet<string> = new Set(),
): ReadonlyArray<T> =>
  threads.filter(
    (thread) =>
      (thread.parked !== true || busy.has(thread.id)) &&
      hostOf(effectiveCheckout(thread)) === machineId,
  );

/**
 * Who of those on a machine (`workersOnMachine`) counts against its cap: all but the resting,
 * workers done with nothing pending (no wake, watch, request, or turn under way). A resting worker
 * keeps its folder and its session there, and its place (`MachineClaim.occupants`), so one
 * messaged back to work opens there as it always did; it may then take the machine over its cap
 * until a worker there finishes or is archived.
 */
export const countedOnMachine = <T extends Pick<Thread, "id">>(
  on: ReadonlyArray<T>,
  resting: ReadonlySet<ThreadId> | undefined,
): ReadonlyArray<T> =>
  resting === undefined || resting.size === 0 ? on : on.filter((thread) => !resting.has(thread.id));

const seatOf = (thread: Placed) => thread.spawnedBy?.placement?.seat;

/**
 * The seats of workers placed on a machine that hold no place against its cap now (archived and
 * at rest, or resting): given up with its provider as the next worker takes a seat there, in the
 * same call. A seat a counted worker or a spawn under way (`held`) holds is never among them.
 */
export const freedSeats = (
  threads: ReadonlyArray<Placed>,
  machineId: string,
  counted: ReadonlyArray<Placed>,
  held: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const keep = new Set([...counted.flatMap((thread) => seatOf(thread) ?? []), ...held]);
  const there = threads
    .filter((thread) => hostOf(effectiveCheckout(thread)) === machineId)
    .flatMap((thread) => seatOf(thread) ?? []);
  return [...new Set(there)].filter((seat) => !keep.has(seat));
};

/**
 * How many seats a machine's provider holds (`row.workers`) that are no worker's here and no
 * spawn's under way: they take room there all the same, so a machine they fill is passed over.
 */
export const unaccountedSeats = (
  row: Pick<ProvidedWorkerMachine, "workers"> | undefined,
  threads: ReadonlyArray<Placed>,
  machineId: string | undefined,
  held: ReadonlyArray<string>,
): number => {
  if (row === undefined) return 0;
  const known = new Set([
    ...threads
      .filter(
        (thread) => machineId !== undefined && hostOf(effectiveCheckout(thread)) === machineId,
      )
      .flatMap((thread) => seatOf(thread) ?? []),
    ...held,
  ]);
  return row.workers.filter((seat) => !known.has(seat)).length;
};

/**
 * How long this Gram keeps a provider's refusal of a seat for headroom (`MachineFullReason`) in
 * mind, so the next spawns pass the machine over: as long as a provider's memory reading stands.
 */
export const NO_ROOM_FOR_MS = 120_000;

/**
 * Whether a machine under its cap takes nobody more, as its provider says it: its `usage.room` is
 * false (as read less than `NO_ROOM_FOR_MS` ago, where it says when), or it refused a seat for
 * headroom less than `NO_ROOM_FOR_MS` ago (`refusedAt`). Only
 * while someone has a seat there (`occupied`): a provider never checks a machine's first seat.
 * For planning alone: the provider decides each seat, so a machine said to have room may still
 * refuse one, and one said to have none is merely passed over for another or a new one.
 */
export const noRoomSaid = (
  row: Pick<ProvidedWorkerMachine, "usage" | "workers"> | undefined,
  refusedAt: number | undefined,
  now: number,
  occupied: boolean,
): boolean =>
  (occupied || (row?.workers.length ?? 0) > 0) &&
  ((row?.usage?.room === false &&
    (row.usage.at === undefined || now - Date.parse(row.usage.at) < NO_ROOM_FOR_MS)) ||
    (refusedAt !== undefined && now - refusedAt < NO_ROOM_FOR_MS));

/** What an orchestrator is told of its other machines with room, as one it named has none. */
export const roomWords = (
  rooms: ReadonlyArray<{ readonly name: string; readonly free: number }>,
): string =>
  rooms.length === 0
    ? ' None of your other machines has room: sandbox: {"shared": true} starts a new shared one.'
    : ` Machines with room: ${rooms.map((each) => `${each.name} (${each.free} free)`).join(", ")}.`;

const placedOnMachine = <T extends Placed>(threads: ReadonlyArray<T>, machineId: string) =>
  threads.filter(
    (thread) => thread.spawnedBy !== undefined && hostOf(effectiveCheckout(thread)) === machineId,
  );

/**
 * How a machine is packed, from the workers placed on it: `exclusive` if any was placed so, else
 * `shared` if any was, else `own`. Undefined: no worker there says (placed before packing was).
 */
export const packingOn = (
  threads: ReadonlyArray<Placed>,
  machineId: string,
): WorkerPacking | undefined => {
  const said = placedOnMachine(threads, machineId).flatMap((thread) =>
    thread.spawnedBy?.placement?.packing === undefined ? [] : [thread.spawnedBy.placement.packing],
  );
  return said.includes("exclusive")
    ? "exclusive"
    : said.includes("dedicated")
      ? "dedicated"
      : said.includes("shared")
        ? "shared"
        : said.includes("own")
          ? "own"
          : undefined;
};

/**
 * How a spawn's `sandbox` asks for its machine, in the words a provider's policy is read in
 * (`packingAllowed`). Undefined: it names a machine outright, which its provider decides.
 */
export const packingPickOf = (sandbox: {
  readonly shareWith?: string | undefined;
  readonly exclusive?: boolean | undefined;
  readonly dedicated?: boolean | undefined;
  readonly shared?: boolean | undefined;
}): PackingPick | undefined =>
  sandbox.shareWith !== undefined
    ? undefined
    : sandbox.exclusive === true
      ? "exclusive"
      : sandbox.dedicated === true
        ? "dedicated"
        : sandbox.shared === true
          ? "shared"
          : "own";

const PICK_WORDS: Readonly<Record<PackingPick, string>> = {
  orchestrator: "your machine",
  own: "a machine of its own",
  exclusive: "a machine never shared",
  dedicated: "a dedicated machine, one worker at a time",
  shared: "a shared machine",
};

/** What an orchestrator is told of a pick its person's provider's policy doesn't allow. */
export const notAllowedWords = (
  pick: PackingPick,
  allowance: Pick<WorkerPackingAllowance, "modes"> | undefined,
  defaulted: boolean,
): string => {
  const instead = pick === "dedicated" ? '{"shared": true}' : '{"dedicated": true}';
  const how = [
    ...new Set(allowance?.modes.map((mode) => (mode === "dedicated" ? "dedicated" : "shared"))),
  ];
  const allows =
    how.length === 0
      ? `it allows neither shared nor dedicated machines. Ask with sandbox: {"own": true}`
      : `it allows ${how.join(" and ")} machines. Ask with sandbox: ${instead}, or {"own": true}`;
  return `${defaulted ? "This workspace puts workers on " : "This worker asks for "}${PICK_WORDS[pick]}, which your organisation doesn't allow: ${allows} for a machine of its own.`;
};

type Picks = Partial<Record<WorkerMachinePick, string>>;

/** A machine's picks as one string, so two spawns that name the same ones compare equal. */
export const picksKey = (picks: Picks): string =>
  JSON.stringify(WORKER_MACHINE_PICKS.map((pick) => picks[pick] ?? null));

/**
 * The picks a machine was started with, from the worker it was started for (the one placed `own`,
 * `exclusive` or `shared` there). Undefined: no worker there says.
 */
export const picksOn = (threads: ReadonlyArray<Placed>, machineId: string): Picks | undefined => {
  const starter = placedOnMachine(threads, machineId).find((thread) => {
    const packing = thread.spawnedBy?.placement?.packing;
    return packing !== undefined && packing !== "named";
  });
  if (starter === undefined) return undefined;
  const kept = starter.spawnedBy?.placement?.picks ?? {};
  return Object.fromEntries(
    WORKER_MACHINE_PICKS.flatMap((pick) => (kept[pick] === undefined ? [] : [[pick, kept[pick]]])),
  );
};

/**
 * The first pick a spawn names that differs from what the machine was started with, in words.
 * Undefined when none does, or nothing says what the machine was started with.
 */
export const picksMismatch = (asked: Picks, machine: Picks | undefined): string | undefined => {
  if (machine === undefined) return undefined;
  for (const pick of WORKER_MACHINE_PICKS) {
    const wanted = asked[pick];
    if (wanted !== undefined && wanted !== machine[pick])
      return `${pick} ${wanted}, and it was started ${machine[pick] === undefined ? `with no ${pick} named` : `with ${pick} ${machine[pick]}`}`;
  }
  return undefined;
};

/**
 * How many workers a machine carries here: the provider's own count for that machine (as its list
 * says it, or as it last answered a seat there, `said`), else what it says a machine of that size
 * is for, where a machine with no size named is the size the provider starts one at; else the
 * default. Each lowered by the workspace's cap.
 */
export const machineCap = (
  charter: Pick<OrchestratorCharter, "workersPerMachine"> | undefined,
  sharing:
    | {
        readonly workers: Readonly<Record<string, number>>;
        readonly size?: string | undefined;
        readonly packing?: WorkerPackingAllowance | undefined;
      }
    | undefined,
  machine: {
    readonly size?: string | undefined;
    readonly row?: ProvidedWorkerMachine | undefined;
    readonly said?: number | undefined;
    /** How it was asked for: a `dedicated` machine carries one worker. */
    readonly mode?: string | undefined;
  },
): number => {
  const size = machine.row?.size ?? machine.size ?? sharing?.size;
  const allows = packingCap(sharing?.packing);
  return Math.min(
    workersPerMachineOf(
      charter,
      machine.row?.cap ?? machine.said ?? (size === undefined ? undefined : sharing?.workers[size]),
    ),
    allows ?? WORKERS_PER_MACHINE_MAX,
    machine.mode === "dedicated" || machine.row?.mode === "dedicated" ? 1 : WORKERS_PER_MACHINE_MAX,
  );
};

const listed = (workers: ReadonlyArray<Pick<Thread, "id" | "title">>) =>
  workers.map((worker) => `${worker.title} [thread ${worker.id}]`).join("; ");

/** What an orchestrator is told when a machine it named has no room. */
export const fullWords = (
  name: string,
  cap: number,
  workers: ReadonlyArray<Pick<Thread, "id" | "title">>,
  coming: number,
  elsewhere = "",
): string =>
  `${name} is for ${cap} worker${cap === 1 ? "" : "s"} and has ${workers.length + coming} (${[
    ...(workers.length === 0 ? [] : [listed(workers)]),
    ...(coming === 0 ? [] : [`${coming} being spawned`]),
  ].join(
    "; ",
  )}), so no worker was placed on it. Decide: wait for one to finish (schedule_wake with condition threadFinished, then spawn again); let Gram pick a machine with room (sandbox: {"shared": true}); give it a machine of its own (sandbox: {"own": true}); or run it on yours (sandbox: {"own": false}).${elsewhere}`;

const SEAT_WORDS: Readonly<Record<SeatRefusal, string>> = {
  machine_full: "it takes no more workers at its size",
  exclusive: "it was started for one worker only and is never shared",
  other_orchestrator: "it was started for another orchestrator's workers",
  environment_mismatch: "it runs in another environment than this worker is meant for",
  released: "it was released and is being put away",
  other: "its provider refused",
};

/** What an orchestrator is told when a machine's provider gave a worker no seat on it. */
export const seatRefusedWords = (
  name: string,
  code: SeatRefusal,
  message: string,
  elsewhere = "",
): string =>
  `No worker was placed on ${name}: ${SEAT_WORDS[code]} (${message}). Spawn again on another machine: sandbox: {"shared": true} for one with room, {"own": true} for one of its own, or {"own": false} for yours.${elsewhere}`;

/**
 * The charter's line on where workers run by default, for the orchestrator's digest and for the
 * note it gets when the user changes it. Undefined while neither is set: nothing differs from a
 * workspace that never heard of packing.
 */
export const packingLine = (
  charter: Pick<OrchestratorCharter, "workerPacking" | "workersPerMachine">,
): string | undefined => {
  const packing = workerPackingOf(charter);
  const cap = charter.workersPerMachine;
  if (packing === "orchestrator" && cap === undefined) return undefined;
  const where =
    packing === "shared"
      ? 'a spawn with no `sandbox` goes onto one of your shared hosted machines, where one is offered (`sandbox: {"own": false}` keeps one on your machine, `{"own": true}` gives one its own)'
      : packing === "own"
        ? 'a spawn with no `sandbox` gets a hosted machine of its own, where one is offered (`sandbox: {"own": false}` keeps one on your machine, `{"shared": true}` packs one)'
        : packing === "dedicated"
          ? 'a spawn with no `sandbox` gets a dedicated hosted machine, one worker at a time, where one is offered (`sandbox: {"own": false}` keeps one on your machine, `{"shared": true}` packs one)'
          : "a spawn with no `sandbox` runs on your machine";
  return `where workers run: ${where}${cap === undefined ? "" : `; at most ${cap} worker${cap === 1 ? "" : "s"} on one machine`}`;
};

/**
 * A worker's compact row for `list_workers`, with how it was packed onto its machine and the
 * workers it shares it with, where it has either.
 */
export const compactSharedRow = (worker: WorkerLedgerEntry) => ({
  ...compactWorkerRow(worker),
  ...(worker.packing === undefined ? {} : { packing: worker.packing }),
  ...(worker.sharesWith === undefined || worker.sharesWith.length === 0
    ? {}
    : { sharesWith: worker.sharesWith }),
});
