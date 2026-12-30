import {
  AppToolError,
  effectiveCheckout,
  HeavySteps,
  heavyStepsOf,
  hostOf,
  type ThreadId,
  type ThreadStatus,
  workerPackingOf,
} from "@gram/contracts";
import type { ProcShape } from "@gram/git";
import * as Clock from "effect/Clock";
import { ChangeHolds } from "../persistence/words-sources.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { defineAppTool } from "../app-tools/definition.ts";
import type { MachineUsage, ProvidedWorkerMachine } from "../embedding/worker-seats.ts";
import { localMoveEnd } from "../host/move-end.ts";
import { offlineTooLong } from "../host/stale-machines.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { makeMoveWorker, type MoveWorkerDeps, type MovePlanner } from "./move-worker-tool.ts";
import { type HeavyTurnsDeps, makeHeavyTurns } from "./heavy-turns-coordinator.ts";
import { makeRequestResources } from "./request-resources-tool.ts";
import {
  countedOnMachine,
  machineCap,
  packingOn,
  reservedSeats,
  unaccountedSeats,
  workersOnMachine,
} from "./worker-packing.ts";
import { requestWorkerResize } from "./worker-resize.ts";
import { charterOf, placedThreads } from "./worker-placed.ts";
import { type WorkerSandboxDeps, workerMachineSourceFor } from "./worker-sandbox.ts";

const failWith = (tool: string) => (message: string) => new AppToolError({ tool, message });

const statusReader = (runtimes: Pick<ThreadRuntimesShape, "status">) => (id: ThreadId) =>
  runtimes.status(id).pipe(Effect.orElseSucceed((): ThreadStatus => "cold"));

const AT_REST: ReadonlySet<ThreadStatus> = new Set(["cold", "idle", "error"]);

/**
 * What a machine is short of, as its provider says it (`MachineUsage.pressure`), with since when
 * (the earlier of the two). Undefined: the provider said nothing of pressure.
 */
export const pressureOf = (
  usage: MachineUsage | undefined,
):
  | { readonly pressure: "none" | "cpu" | "memory" | "both"; readonly pressureSince?: string }
  | undefined => {
  const said = usage?.pressure;
  if (said === undefined) return undefined;
  const { cpu, memory } = said;
  if (cpu === undefined)
    return memory === undefined
      ? { pressure: "none" }
      : { pressure: "memory", pressureSince: memory };
  if (memory === undefined) return { pressure: "cpu", pressureSince: cpu };
  return {
    pressure: "both",
    pressureSince: Date.parse(cpu) <= Date.parse(memory) ? cpu : memory,
  };
};

/**
 * Whether an orchestrator's `worker_machines` lists a machine its workers were on, or one of the
 * person's with no worker (`candidate`). An offline workers' machine is listed only while a live
 * worker of the orchestrator is on it (`atWork`: not finished, not archived), a spawn holds a seat
 * there, or its provider says it is running or holds seats on it; a stopped, empty one, however
 * recently it stopped, is not. One set aside here is not listed unless a live worker is on it. Any
 * other machine (the orchestrator's own, or one a person joined) is listed as it always was.
 */
export const listedForOrchestrator = (
  machine: {
    readonly onDemand?: string | undefined;
    readonly onlineSince?: number | undefined;
    readonly offlineFor?: number | undefined;
  },
  seen: {
    readonly candidate: boolean;
    readonly atWork: boolean;
    readonly setAside: boolean;
    readonly held: boolean;
    readonly row: Pick<ProvidedWorkerMachine, "running" | "workers"> | undefined;
  },
): boolean => {
  if (!seen.candidate) return false;
  if (seen.atWork) return true;
  if (seen.setAside) return false;
  if (machine.onDemand !== "worker") return !offlineTooLong(machine);
  return (
    machine.onlineSince !== undefined ||
    seen.held ||
    seen.row?.running === true ||
    (seen.row?.workers.length ?? 0) > 0
  );
};

export interface WorkerMachineToolsDeps {
  /** The turns heavy steps take (`makeWorkerHeavyTurns`), shared with `start_job`. */
  readonly heavyTurns?: Effect.Success<ReturnType<typeof makeHeavyTurns>> | undefined;
  readonly sandbox: WorkerSandboxDeps;
  readonly runtimes: Pick<ThreadRuntimesShape, "status" | "sendNotice"> &
    Partial<Pick<ThreadRuntimesShape, "relocate" | "startSession" | "updateThread">>;
  /** The planner of a spawn's `sandbox`, which places a moved worker too; without it, no `move_worker`. */
  readonly workerSandbox?: MovePlanner | undefined;
  /** A worker's own wake, for one told to wait its turn for a heavy step (`HeavyTurnsDeps`). */
  readonly fallbackWake: HeavyTurnsDeps["fallbackWake"];
  /** Whether a joined machine is set aside here (`PairedMachine.setAside`). Left out: none is. */
  readonly setAside?: ((id: string) => boolean) | undefined;
  /**
   * What a move works with, taken when the tools are built (a tool call runs with none of the
   * server's services): the joined machines' connections, and this computer's git and data folder
   * for its own end. Without `hosts`, `move_worker` refuses every move.
   */
  readonly moves?: {
    readonly hosts?: MoveWorkerDeps["hosts"];
    readonly proc?: ProcShape | undefined;
    readonly dataDir?: string | undefined;
  };
}

/** The turns heavy steps take on the machines `sandbox` knows (`heavy-turns-coordinator.ts`). */
export const makeWorkerHeavyTurns = ({
  sandbox,
  runtimes,
  fallbackWake,
}: Pick<WorkerMachineToolsDeps, "sandbox" | "runtimes" | "fallbackWake">) => {
  const { store, joined } = sandbox;
  return makeHeavyTurns({
    machineOf: (caller) =>
      store.getThread(caller).pipe(
        Effect.map((thread) => {
          const host = hostOf(effectiveCheckout(thread));
          const machine = joined().find((each) => each.id === host);
          return machine?.onDemand === undefined
            ? undefined
            : { name: machine.name, fixed: machine.onDemand !== "worker" };
        }),
        Effect.orElseSucceed(() => undefined),
      ),
    charterOf: (caller) =>
      charterOf(store, caller, "request_resources").pipe(Effect.orElseSucceed(() => undefined)),
    resize: (caller, input) => requestWorkerResize(sandbox, caller, input),
    runtimes,
    fallbackWake,
    titleOf: (thread, reader) =>
      Effect.all([store.getThread(thread), store.getThread(reader)]).pipe(
        Effect.map(([holder, asking]) =>
          holder.spawnedBy?.threadId === asking.spawnedBy?.threadId ? holder.title : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      ),
  });
};

/**
 * The tools an orchestrator and its workers look after hosted machines with: `request_resources`
 * (a worker's machine holds more for a heavy step), `worker_machines` (which machines, who is
 * on each, how much room) and `move_worker` (one of its workers, to another machine).
 */
export const makeWorkerMachineTools = ({
  heavyTurns: given,
  sandbox,
  runtimes,
  workerSandbox,
  setAside = () => false,
  fallbackWake,
  moves = {},
}: WorkerMachineToolsDeps): Effect.Effect<
  ReadonlyArray<ReturnType<typeof defineAppTool>>,
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const { store, joined } = sandbox;
    const read = (tool: string, id: ThreadId) =>
      store
        .getThread(id)
        .pipe(Effect.mapError(() => failWith(tool)(`No thread ${id} can be read.`)));
    const atRestOrNot = statusReader(runtimes);

    const heavyTurns = given ?? (yield* makeWorkerHeavyTurns({ sandbox, runtimes, fallbackWake }));

    const view = (caller: ThreadId) =>
      Effect.gen(function* () {
        const tool = "worker_machines";
        const fail = failWith(tool);
        const me = yield* read(tool, caller);
        const orchestratorId = me.spawnedBy?.threadId ?? caller;
        const asWorker = me.spawnedBy !== undefined;
        const orchestrator = asWorker ? yield* read(tool, orchestratorId) : me;
        const { threads, finished } = yield* placedThreads(sandbox, orchestratorId, tool);
        const charter = yield* charterOf(store, orchestratorId, tool);
        const found = yield* workerMachineSourceFor(sandbox, orchestratorId, tool);
        const source = found === undefined || "refused" in found ? undefined : found;
        const offer = source === undefined ? undefined : yield* source.sharing;
        const rows =
          offer === undefined || source === undefined ? undefined : yield* source.machines;
        const theirs = threads.filter((thread) => thread.spawnedBy?.threadId === orchestratorId);
        const own = hostOf(effectiveCheckout(orchestrator));
        const hostsOf = new Set(theirs.map((thread) => hostOf(effectiveCheckout(thread))));
        const atWorkOn = new Set(
          theirs
            .filter((thread) => thread.parked !== true && !finished.has(thread.id))
            .map((thread) => hostOf(effectiveCheckout(thread))),
        );
        const shown = joined().filter((machine) =>
          asWorker
            ? machine.id === hostOf(effectiveCheckout(me))
            : machine.id === own
              ? !offlineTooLong(machine) || atWorkOn.has(machine.id)
              : listedForOrchestrator(machine, {
                  candidate:
                    hostsOf.has(machine.id) ||
                    (source?.theirs(machine) === true &&
                      !threads.some(
                        (thread) =>
                          thread.spawnedBy !== undefined &&
                          hostOf(effectiveCheckout(thread)) === machine.id,
                      )),
                  atWork: atWorkOn.has(machine.id),
                  setAside: setAside(machine.id),
                  held: reservedSeats(machine.name).length > 0,
                  row: rows?.find((each) => each.name === machine.name),
                }),
        );
        if (asWorker && shown.length === 0)
          return yield* fail(
            "You run on your orchestrator's machine or this one, not a hosted machine, so there is no machine of workers to show.",
          );
        const statuses = new Map<ThreadId, ThreadStatus>();
        for (const thread of theirs)
          if (
            thread.parked !== true &&
            shown.some((m) => m.id === hostOf(effectiveCheckout(thread)))
          )
            statuses.set(thread.id, yield* atRestOrNot(thread.id));
        const killed = new Map<string, { readonly lastHour: number; readonly last: number }>();
        for (const machine of shown) {
          const kills = yield* heavyTurns.killsOn(machine.name);
          if (kills !== undefined) killed.set(machine.name, kills);
        }
        const machines = shown.map((machine) => {
          const row = rows?.find((each) => each.name === machine.name);
          const on = theirs.filter(
            (thread) => hostOf(effectiveCheckout(thread)) === machine.id && thread.parked !== true,
          );
          const resting = new Set(
            on
              .filter(
                (thread) =>
                  finished.has(thread.id) && AT_REST.has(statuses.get(thread.id) ?? "cold"),
              )
              .map((thread) => thread.id),
          );
          const counted = countedOnMachine(workersOnMachine(threads, machine.id), resting);
          const held = reservedSeats(machine.name);
          const seated = new Set(
            threads.flatMap((thread) =>
              hostOf(effectiveCheckout(thread)) === machine.id
                ? (thread.spawnedBy?.placement?.seat ?? [])
                : [],
            ),
          );
          const taken =
            counted.length +
            held.filter((seat) => !seated.has(seat)).length +
            unaccountedSeats(row, threads, machine.id, held);
          const hosted = machine.onDemand === "worker";
          const cap = hosted ? machineCap(charter, offer, { row }) : undefined;
          const packing = sandbox.claims?.get(machine.name)?.mode ?? packingOn(threads, machine.id);
          const kills = killed.get(machine.name);
          return {
            name: machine.name,
            online: machine.onlineSince !== undefined,
            ...(machine.id === own ? { orchestrators: true as const } : {}),
            ...(packing === undefined ? {} : { packing }),
            ...(row?.size === undefined ? {} : { size: row.size }),
            ...(row?.held === undefined ? {} : { holds: row.held }),
            ...(row?.architecture === undefined ? {} : { architecture: row.architecture }),
            ...(row?.isolation === undefined ? {} : { isolation: row.isolation }),
            ...(row?.environment === undefined ? {} : { environment: row.environment }),
            ...(cap === undefined ? {} : { cap, room: Math.max(0, cap - taken) }),
            ...(row === undefined
              ? {}
              : { usage: row.usage ?? ("not measured" as const), ...pressureOf(row.usage) }),
            ...(kills === undefined
              ? {}
              : {
                  memoryKills: {
                    lastHour: kills.lastHour,
                    last: new Date(kills.last).toISOString(),
                  },
                }),
            inTurn: on.filter((thread) => !AT_REST.has(statuses.get(thread.id) ?? "cold")).length,
            workers: on.map((thread) => ({
              threadId: thread.id,
              title: thread.title,
              status: statuses.get(thread.id) ?? "cold",
              ...(finished.has(thread.id) ? { finished: true as const } : {}),
              ...(resting.has(thread.id) ? { resting: true as const } : {}),
              ...(thread.id === caller ? { you: true as const } : {}),
            })),
          };
        });
        return {
          machines,
          ...(asWorker
            ? {}
            : {
                default:
                  source === undefined ? "orchestrator" : workerPackingOf(charter, offer?.packing),
                ...(charter?.workersPerMachine === undefined
                  ? {}
                  : { workersPerMachine: charter.workersPerMachine }),
                heavySteps: heavyStepsOf(charter),
              }),
        };
      });

    const workerMachines = defineAppTool({
      descriptor: {
        name: "worker_machines",
        class: "read",
        description:
          "Your workers' machines (a worker: its own), each with `packing`, size, `cap`, `room` (free slots; resting workers take none), `inTurn`, `workers`, `usage` and `pressure` as measured (put no more workers on one under `pressure`); for an orchestrator, its own machine and the `default` too. `machine` names one.",
      },
      audience: ["orchestrator", "worker"],
      input: Schema.Struct({ machine: Schema.optionalKey(Schema.NonEmptyString) }),
      handle: (caller, { machine }) =>
        Effect.map(view(caller), (seen) =>
          machine === undefined
            ? seen
            : { ...seen, machines: seen.machines.filter((each) => each.name === machine) },
        ),
    });

    const requestResources = makeRequestResources(heavyTurns.ask);

    const heavySteps = defineAppTool({
      descriptor: {
        name: "heavy_steps",
        class: "self",
        description:
          "Shared machines: `takeTurns` (default; heavy steps wait their turn) or `grow` (ask the next size up; costs more). The user sees your `reason`.",
      },
      audience: ["orchestrator"],
      input: Schema.Struct({
        value: HeavySteps,
        reason: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
      }),
      handle: (caller, { value, reason }) =>
        Effect.gen(function* () {
          const tool = "heavy_steps";
          const authority = yield* sandbox.orchestration.authorityOf(caller);
          if (authority === undefined)
            return yield* failWith(tool)("Only a workspace's orchestrator sets this.");
          const at = yield* Clock.currentTimeMillis;
          yield* sandbox.orchestration
            .editCharter(authority.state.workspace.id, (standing) => {
              const { heavySteps: _was, heavyStepsSet: _set, ...rest } = standing;
              return {
                ...rest,
                ...(value === "takeTurns" ? {} : { heavySteps: value }),
                heavyStepsSet: { value, by: "orchestrator", at, reason },
              };
            })
            .pipe(
              Effect.provideService(ChangeHolds, []),
              Effect.mapError((error) => failWith(tool)(error.message)),
            );
          return {
            heavySteps: value,
            said:
              value === "grow"
                ? "Heavy steps on your shared machines now grow the machine when more ask for room than it runs, within what the organisation allows; the user sees that you set it and why."
                : "Heavy steps on your shared machines now take turns; the user sees that you set it and why.",
          };
        }),
    });
    const { relocate, startSession, updateThread } = runtimes;
    if (
      workerSandbox === undefined ||
      relocate === undefined ||
      startSession === undefined ||
      updateThread === undefined
    )
      return [requestResources, workerMachines, heavySteps];
    const { proc, dataDir } = moves;
    const headless = sandbox.workerHosts?.headless !== undefined;
    const here = headless ? undefined : sandbox.workerHosts?.local;
    const moveWorker = makeMoveWorker({
      orchestration: sandbox.orchestration,
      store,
      runtimes: {
        relocate,
        startSession,
        updateThread,
        status: runtimes.status,
        sendNotice: runtimes.sendNotice,
      },
      joined,
      ownerOf: sandbox.workerHosts?.ownerOf ?? (() => undefined),
      headless,
      planner: workerSandbox,
      hosts: moves.hosts,
      local:
        proc === undefined || dataDir === undefined || here === undefined
          ? undefined
          : localMoveEnd({
              proc,
              worktrees: here.worktrees,
              dataDir,
              projects: store.listProjects.pipe(Effect.orElseSucceed(() => [])),
            }),
    });
    yield* Effect.forkScoped(moveWorker.settleLoop);
    return [requestResources, workerMachines, heavySteps, moveWorker.tool];
  });
