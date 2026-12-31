import {
  AppToolError,
  type Checkout,
  effectiveCheckout,
  hostOf,
  isLocalHost,
  type Thread,
  type ThreadId,
  type WorkerPlacement,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { newSeat } from "../embedding/worker-seats.ts";
import { releaseFence, seatRefusedWords, type SeatHolds } from "./worker-packing.ts";
import type { WorkerMachineSource } from "../embedding/worker-machines.ts";
import { charterOf, workerMachineSourceFor, type WorkerSandboxDeps } from "./worker-placed.ts";
import { occupantKey, type WorkerPlacementService } from "./worker-placement.ts";

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a holder no thread has: it matches no claim and names no orchestrator
const NOBODY = "" as ThreadId;
const UNDECIDED =
  "Whether this thread has a place on its machine couldn't be decided now, so its session wasn't opened. Try again in a moment.";

/**
 * The placement decision where it can't be gone round (`worker-placement.ts`). The orchestration
 * service calls both, so a held brief started later, a routine's spawn or an adoption is held to
 * what `spawn_worker`'s `sandbox` is held to.
 *
 * `confirm` admits the worker `caller` is about to make on the machine `hostId`, and gives the
 * placement it is made with. A machine that isn't a workers' machine is none of this: `given` as
 * it came. On one, the spawn's own placement (its packing, picks and seat, as `sandbox` resolved
 * them) is decided again; a spawn that carries none is a worker placed by name. Its seat is taken
 * with the provider here if nothing took it before.
 *
 * `adopting` says whether `thread` may become `holder`'s worker with `target` as its checkout,
 * and the placement it keeps. A machine stays its claim's orchestrator's whoever takes one of its
 * workers on:
 *
 * - taken on by the machine's own orchestrator, it is placed as any worker named there is;
 * - taken on by another, it must be alone there, and stays alone: the machine takes no other
 *   worker while it carries one of another orchestrator's (`decidePlacement`). It keeps no
 *   placement of its own, so nothing about it ever says the machine is its new orchestrator's.
 *   The machine's claim is written down first, where it wasn't yet;
 * - a thread is never moved onto a workers' machine by being taken on.
 *
 * `reviving` is the same question for an archived thread coming back to the machine its folder is
 * on, a worker or one that is no orchestrator's any more (which must then be alone there): archived, it gave its place up, and others may have been placed there since. It answers
 * why it may not come back, or nothing; allowed, its place is held from here on.
 *
 * `takes` says, before anything is started for a move, whether the provider takes `thread`'s
 * branches along to one of its workers' machines: `up` for its one branch from this computer
 * (`sharing.movesUp`), `from` for those of the provider's machine it leaves (`sharing.moves`); the
 * same decision `moving` makes (`handing`), and neither when the provider can't be read.
 *
 * `opening` is asked as a session opens: no session opens on a workers' machine for a thread
 * that has no place there. One that holds a place (`MachineClaim.occupants`) opens; any other is
 * decided then, as a return from the archive is, whatever led its session to open (a message to
 * an archived worker, a close undone, a thread started on the machine by hand).
 */
/** A moved worker's place on the machine it goes to (`WorkerAdmissionHook.moving`). */
export interface MovingPlace {
  readonly placement: WorkerPlacement | undefined;
  readonly giveUp: Effect.Effect<void>;
  /** The machine it came from and its seat there, where the provider is told of moves. */
  readonly movedFrom?: { readonly machine: string; readonly seat?: string | undefined };
  /**
   * It came from one of the provider's workers' machines, and the provider isn't told of moves:
   * its branches stay that machine's.
   */
  readonly untold?: true;
  /** It moves up from this computer, and the provider takes its one branch (`sharing.movesUp`). */
  readonly movedUp?: true;
  /** With `movedUp`: the branch may name its pull request (`sharing.movesUpPullRequests`). */
  readonly movedUpPullRequests?: true;
}

/**
 * How telling a provider of a move came out (`handOver`): it took it, or keeps nothing to take;
 * it took it and moved none of the branches named (`none`: never pushed from the machine left, or
 * already moved by an ask whose answer was lost); it refused, in its words, which is final; or it
 * didn't answer, and is asked again.
 */
const NO_LONGER_TAKES =
  "its provider no longer takes a pull request's branch with a move up, so the branch isn't handed over: move the worker back to push it";
const UNCHECKED = "its pull request's branch couldn't be checked again before it was handed over";
export type HandOverOutcome = "done" | "none" | "unknown" | { readonly refused: string };

export const makeWorkerAdmission = ({
  deps,
  placement,
  seatHolds,
  tookSeat,
  hasSeat,
  resting,
}: {
  readonly deps: Omit<WorkerSandboxDeps, "orchestration" | "claims" | "busy" | "runtimes">;
  readonly placement: WorkerPlacementService;
  readonly seatHolds: SeatHolds;
  readonly tookSeat: (seat: string) => void;
  readonly hasSeat: (seat: string) => boolean;
  /**
   * The resting workers of `caller`'s workspace (`countedOnMachine`), for a spawn's placement as
   * its worker is made. Not asked as a session opens: that runs under the thread's own lock.
   */
  readonly resting?: ((caller: ThreadId) => Effect.Effect<ReadonlySet<ThreadId>>) | undefined;
}) => {
  const { store, joined } = deps;
  const workersMachine = (hostId: string | undefined) => {
    const machine = hostId === undefined ? undefined : joined().find((each) => each.id === hostId);
    return machine?.onDemand === "worker" ? machine : undefined;
  };
  const confirm = (
    caller: ThreadId,
    hostId: string | undefined,
    given: WorkerPlacement | undefined,
    tool: "spawn_worker" | "move_worker" = "spawn_worker",
  ): Effect.Effect<WorkerPlacement | undefined, AppToolError> =>
    Effect.gen(function* () {
      const machine = workersMachine(hostId);
      if (machine === undefined) return given;
      const fail = (message: string) => new AppToolError({ tool, message });
      const source = yield* workerMachineSourceFor(deps, caller, tool);
      if (source === undefined || "refused" in source || !source.theirs(machine))
        return yield* fail(
          `${machine.name} is a machine for another's workers, so no worker of yours is placed on it. Leave out machine to run the worker on yours.`,
        );
      const own = given?.machine === machine.name ? given : undefined;
      const seat = own?.seat ?? newSeat();
      const offer = yield* source.sharing;
      const atRest = resting === undefined ? undefined : yield* resting(caller);
      const admitted = yield* placement.place({
        caller,
        name: machine.name,
        machine,
        as: own?.packing ?? "named",
        picks: own?.picks ?? {},
        seat,
        charter: yield* charterOf(store, caller, tool),
        sharing: offer,
        comingUp: false,
        tool,
        resting: atRest,
      });
      if (offer !== undefined && !hasSeat(seat)) {
        const detach = yield* placement.freed(machine.name, machine, atRest);
        const answered = yield* source.seats({
          name: machine.name,
          orchestrator: caller,
          attach: {
            worker: seat,
            environment: own?.picks?.["environment"] ?? admitted.claim.picks["environment"],
          },
          ...(detach.length === 0 ? {} : { detach }),
        });
        if (answered.kind === "refused" || answered.kind === "unknown") {
          seatHolds.release(machine.name, seat);
          return yield* fail(
            answered.kind === "refused"
              ? answered.code === "pausing"
                ? `${machine.name} is being put to rest, so no worker was placed on it. ${tool === "move_worker" ? "Move it" : "Spawn"} again in a minute.`
                : seatRefusedWords(machine.name, answered.code, answered.message)
              : `Whether ${machine.name} has room for this worker couldn't be confirmed (${answered.message}), so it wasn't placed there. ${tool === "move_worker" ? "Move it" : "Spawn"} again in a moment.`,
          );
        }
        if (answered.kind === "seats") tookSeat(seat);
      }
      return {
        ...(own ?? { machine: machine.name, shared: true, packing: "named" as const }),
        seat,
      };
    });

  const sharingFor = (orchestrator: ThreadId) =>
    workerMachineSourceFor(deps, orchestrator, "adopt_thread").pipe(
      Effect.flatMap((source) =>
        source === undefined || "refused" in source ? Effect.succeed(undefined) : source.sharing,
      ),
      Effect.orElseSucceed(() => undefined),
    );
  const adopting = (
    thread: Thread,
    holder: ThreadId,
    target: Checkout,
    keepPlace = false,
  ): Effect.Effect<WorkerPlacement | undefined, string> =>
    Effect.gen(function* () {
      const kept = thread.spawnedBy?.placement;
      const machine = workersMachine(hostOf(target));
      if (machine === undefined) return undefined;
      if (hostOf(effectiveCheckout(thread)) !== machine.id)
        return yield* Effect.fail(
          `${machine.name} is a machine for an orchestrator's workers: a thread isn't moved onto one by being taken on. Spawn a worker there instead.`,
        );
      const threads = yield* store.listThreads.pipe(
        Effect.mapError(() => "The workspace's workers can't be read now."),
      );
      const claim = placement.claimOf(machine.name, machine, threads);
      const seat = kept?.seat ?? newSeat();
      if (claim?.orchestrator === holder) {
        yield* placement
          .place({
            caller: holder,
            name: machine.name,
            machine,
            as: claim.mode === "exclusive" ? "exclusive" : "named",
            picks: claim.mode === "exclusive" ? claim.picks : {},
            seat,
            occupant: occupantKey(thread),
            thread: thread.id,
            charter: yield* charterOf(store, holder, "adopt_thread").pipe(
              Effect.orElseSucceed(() => undefined),
            ),
            sharing: yield* sharingFor(holder),
            comingUp: false,
            tool: "adopt_thread",
          })
          .pipe(Effect.mapError((error) => error.message));
        if (!keepPlace) seatHolds.release(machine.name, seat);
        return kept?.machine === machine.name ? kept : undefined;
      }
      if (claim?.mode === "exclusive")
        return yield* Effect.fail(
          `${machine.name} was started for one worker only and is never shared, so “${thread.title}” has no place on it.`,
        );
      const others = yield* placement.on(threads, machine, thread.id);
      const coming = seatHolds.on(machine.name).filter((each) => each !== seat).length;
      if (others.length + coming > 0)
        return yield* Effect.fail(
          `“${thread.title}” runs on ${machine.name}, a machine another orchestrator's workers share${
            others[0] === undefined ? "" : ` (${others[0].title} is on it)`
          }. A machine is shared within one orchestrator only, so it isn't taken on while it is there.`,
        );
      if (keepPlace) {
        seatHolds.hold(machine.name, seat);
        placement.occupy(machine.name, occupantKey(thread));
        yield* Effect.promise(() => releaseFence.settled(machine.name));
      }
      return undefined;
    });

  const reviving = (thread: Thread): Effect.Effect<string | undefined> =>
    adopting(thread, thread.spawnedBy?.threadId ?? NOBODY, effectiveCheckout(thread), true).pipe(
      Effect.as(undefined),
      Effect.catch((refused) => Effect.succeed<string | undefined>(refused)),
    );

  const opening = (thread: Thread): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const machine = workersMachine(hostOf(effectiveCheckout(thread)));
      if (machine === undefined) return undefined;
      const threads = yield* store.listThreads;
      placement.claimOf(machine.name, machine, threads);
      const { keys } = yield* placement.admitted(machine.name, machine, threads, thread.id);
      return thread.parked !== true && keys.includes(occupantKey(thread))
        ? undefined
        : yield* reviving(thread);
    }).pipe(Effect.catchCause(() => Effect.succeed<string | undefined>(UNDECIDED)));

  const handing = (
    seats: WorkerMachineSource | undefined,
    offer: Effect.Success<WorkerMachineSource["sharing"]> | undefined,
    thread: Thread,
  ) => {
    const was = thread.spawnedBy?.placement;
    const left =
      was === undefined
        ? undefined
        : joined().find((each) => each.name === was.machine && each.onDemand === "worker");
    const told = seats !== undefined && offer?.moves === true && left !== undefined;
    const theirs = was !== undefined && left !== undefined && seats?.theirs(left) === true;
    const up = seats !== undefined && offer?.movesUp === true && isLocalHost(thread.checkout);
    return {
      up,
      pullRequests: up && offer?.movesUpPullRequests === true,
      from: told && theirs ? { machine: was.machine, seat: was.seat } : undefined,
      untold: !told && theirs,
    };
  };

  const takes = (
    caller: ThreadId,
    thread: Thread,
  ): Effect.Effect<{
    readonly up: boolean;
    readonly pullRequests?: boolean;
    readonly from: boolean;
  }> =>
    Effect.gen(function* () {
      const source = yield* workerMachineSourceFor(deps, caller, "move_worker");
      const seats = source === undefined || "refused" in source ? undefined : source;
      const offer = seats === undefined ? undefined : yield* seats.sharing;
      const handed = handing(seats, offer, thread);
      return {
        up: handed.up,
        pullRequests: handed.pullRequests,
        from: handed.from !== undefined,
      };
    }).pipe(Effect.orElseSucceed(() => ({ up: false, pullRequests: false, from: false })));

  const moving = (
    caller: ThreadId,
    thread: Thread,
    hostId: string | undefined,
    given: WorkerPlacement | undefined,
  ): Effect.Effect<MovingPlace, AppToolError> =>
    Effect.gen(function* () {
      const tool = "move_worker";
      const machine = workersMachine(hostId);
      if (machine === undefined) return { placement: given, giveUp: Effect.void };
      const placed = yield* confirm(caller, hostId, given, tool);
      const seat = placed?.seat;
      if (placed === undefined || seat === undefined)
        return { placement: placed, giveUp: Effect.void };
      const source = yield* workerMachineSourceFor(deps, caller, tool);
      const seats = source === undefined || "refused" in source ? undefined : source;
      const offer = seats === undefined ? undefined : yield* seats.sharing;
      const giveUp = Effect.gen(function* () {
        seatHolds.release(machine.name, seat);
        if (seats !== undefined && offer !== undefined)
          yield* seats.seats({ name: machine.name, detach: [seat] });
      }).pipe(Effect.ignore);
      const { up, pullRequests, from, untold } = handing(seats, offer, thread);
      return {
        placement: placed,
        giveUp,
        ...(up ? { movedUp: true as const } : {}),
        ...(pullRequests ? { movedUpPullRequests: true as const } : {}),
        ...(from === undefined ? {} : { movedFrom: from }),
        ...(untold ? { untold: true as const } : {}),
      };
    });

  const handOver = (
    thread: Thread,
    stillHanded?: (
      owed: NonNullable<NonNullable<Thread["relocated"]>["handOver"]>,
    ) => Effect.Effect<undefined | "unknown" | { readonly refused: string }>,
  ): Effect.Effect<HandOverOutcome> =>
    Effect.gen(function* () {
      const owed = thread.relocated?.handOver;
      const at = thread.spawnedBy?.placement;
      const caller = thread.spawnedBy?.threadId;
      if (owed === undefined || at?.seat === undefined || caller === undefined) return "done";
      const machine = joined().find(
        (each) => each.name === at.machine && each.onDemand === "worker",
      );
      const source = yield* workerMachineSourceFor(deps, caller, "move_worker");
      if (machine === undefined || source === undefined || "refused" in source) return "unknown";
      if (owed.up === true && owed.branches.some((each) => each.pullRequest !== undefined)) {
        const offer = yield* source.sharing;
        if (offer === undefined) return "unknown";
        if (offer.movesUp !== true || offer.movesUpPullRequests !== true)
          return { refused: NO_LONGER_TAKES };
        const still = stillHanded === undefined ? { refused: UNCHECKED } : yield* stillHanded(owed);
        if (still !== undefined) return still;
      }
      const claim = placement.claimOf(machine.name, machine, yield* store.listThreads);
      const answered = yield* source.seats({
        name: machine.name,
        orchestrator: caller,
        attach: {
          worker: at.seat,
          environment: at.picks?.["environment"] ?? claim?.picks["environment"],
          ...(owed.up === true
            ? {
                movedUp: {
                  branches: owed.branches.flatMap(({ repository, branch, head, pullRequest }) =>
                    head === undefined
                      ? []
                      : [
                          {
                            repository,
                            branch,
                            head,
                            ...(pullRequest === undefined ? {} : { pullRequest }),
                          },
                        ],
                  ),
                },
              }
            : { movedFrom: { name: owed.machine, seat: owed.seat, branches: owed.branches } }),
        },
      });
      if (answered.kind === "refused") return { refused: answered.message };
      if (answered.kind === "unknown") return "unknown";
      return answered.kind === "seats" && answered.moved?.branches === 0 && owed.branches.length > 0
        ? "none"
        : "done";
    }).pipe(Effect.catchCause(() => Effect.succeed<HandOverOutcome>("unknown")));

  return { confirm, adopting, reviving, opening, moving, takes, handOver };
};
export type WorkerAdmission = ReturnType<typeof makeWorkerAdmission>;
