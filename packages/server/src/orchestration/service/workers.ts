import { usageWindows } from "../subscription-usage.ts";
import {
  autonomyOf,
  type HostId,
  isPinned,
  type Thread,
  type ThreadId,
  type LedgerPacking,
  ledgerPackingOf,
  type UserInput,
  type WorkerReport,
  type WorkspaceState,
  type WorkspaceId,
  defaultSlotOf,
  inlineText,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import { redactText } from "../../logging/redact.ts";
import {
  filterWorkers,
  isLiveWorker,
  ledgerOf,
  visibleFeatures,
  type WorkerFacts,
} from "../ledger.ts";
import { wakesOf, withNotes } from "../outbox.ts";
import { ledgerQuestions } from "../worker-questions.ts";
import { slotHereNow } from "../../runtime/model-slots.ts";
import {
  coordinationAllows,
  fullAutonomyAllows,
  rosterOf,
  workerModelLabel,
  USER_HOLD_IDLE_MS,
  userHoldLapsesAt,
  workerMergesOwnAtFull,
} from "../rules.ts";
import { heldOf, workersOf, pausedFeatureOf, type OrchestrationKit } from "./kit.ts";
import type { OrchestrationShape } from "./shape.ts";
import type { LedgerWatch } from "./ledger-watch.ts";
import type { Digests } from "./digests.ts";
import { orchestratorsMachine, workerMachine, type NamedMachine } from "./spawning.ts";

/** What workers take from the rest of the service. */
export interface WorkersDeps {
  readonly survey: LedgerWatch["survey"];
  readonly wakeFor: Digests["wakeFor"];
}

type ListedMachine = NamedMachine & { readonly name: string; readonly onlineSince?: number };

/**
 * The joined machines `list_workers` names: the ones a worker of this orchestrator may go on
 * (`workerMachine`), less machines an embedder started for workers that are offline and hold
 * none of this orchestration's workers. Such a machine was made for one worker and went with it,
 * and a deployment that starts many leaves a long tail of them; listing them only crowds the
 * orchestrator's reading. A machine one of its workers is on stays, online or not.
 */
export const machinesForOrchestrator = <M extends ListedMachine>(
  machines: ReadonlyArray<M>,
  context: {
    readonly own: HostId | undefined;
    readonly ownOwner: string | undefined;
    readonly headless: boolean;
    /** The machines this orchestration's workers are on. */
    readonly inUse: ReadonlySet<string>;
  },
): ReadonlyArray<M> =>
  machines.filter((machine) => {
    if (machine.id === context.own || context.inUse.has(machine.id)) return true;
    if ("error" in workerMachine(machine, context)) return false;
    return !(machine.onDemand === "worker" && machine.onlineSince === undefined);
  });

/** Who is on each machine: the workers not yet finished, and how those there were packed. */
export interface MachineSharers {
  /** The unfinished workers on a machine, by its id. */
  readonly on: (hostId: string) => ReadonlyArray<ThreadId>;
  /** How a worker was packed onto its machine, where its orchestrator chose. */
  readonly packingOf: (threadId: ThreadId) => LedgerPacking | undefined;
}

/**
 * Who shares which machine, from every worker of the orchestration, listed or not: a row a filter
 * left out still shares its machine with the ones shown.
 */
export const machineSharers = (
  rows: ReadonlyArray<Parameters<typeof isLiveWorker>[0] & { readonly threadId: ThreadId }>,
  threads: ReadonlyArray<Pick<Thread, "id" | "spawnedBy">>,
): MachineSharers => {
  const byHost = new Map<string, ThreadId[]>();
  for (const row of rows) {
    if (row.hostId === undefined || !isLiveWorker(row)) continue;
    byHost.set(row.hostId, [...(byHost.get(row.hostId) ?? []), row.threadId]);
  }
  const packing = new Map(
    threads.flatMap((thread) =>
      thread.spawnedBy?.placement?.packing === undefined
        ? []
        : [[thread.id, ledgerPackingOf(thread.spawnedBy.placement.packing)] as const],
    ),
  );
  return { on: (hostId) => byHost.get(hostId) ?? [], packingOf: (id) => packing.get(id) };
};

const machinesListed = (
  machines: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly onlineSince?: number;
  }>,
  sharers?: MachineSharers,
) =>
  machines.length === 0
    ? {}
    : {
        machines: machines.map((m) => {
          const workers = sharers?.on(m.id) ?? [];
          return {
            name: m.name,
            online: m.onlineSince !== undefined,
            ...(workers.length === 0 ? {} : { workers }),
          };
        }),
      };

/**
 * Each worker on another machine with that machine's name and whether it is dialled in, so the
 * orchestrator reads where a worker runs on its row rather than matching ids.
 */
export const withMachines = <
  W extends { readonly hostId?: HostId | undefined; readonly threadId?: ThreadId },
>(
  workers: ReadonlyArray<W>,
  machines: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly onlineSince?: number;
  }>,
  sharers?: MachineSharers,
): ReadonlyArray<
  W & {
    readonly machine?: { readonly name: string; readonly online: boolean };
    readonly packing?: LedgerPacking;
    readonly sharesWith?: ReadonlyArray<ThreadId>;
  }
> =>
  workers.map((worker) => {
    const machine =
      worker.hostId === undefined ? undefined : machines.find((m) => m.id === worker.hostId);
    if (machine === undefined) return worker;
    const mine = worker.threadId;
    const packing = mine === undefined ? undefined : sharers?.packingOf(mine);
    const others = (sharers?.on(machine.id) ?? []).filter((id) => id !== mine);
    return {
      ...worker,
      machine: { name: machine.name, online: machine.onlineSince !== undefined },
      ...(packing === undefined ? {} : { packing }),
      ...(others.length === 0 ? {} : { sharesWith: others }),
    };
  });

/**
 * Who wrote the input a worker's agent hasn't read yet, of the user and its orchestrator: the user
 * by `author`, the orchestrator by the thread a message came from. A notice, a sibling's message
 * and Gram's own words don't count.
 */
export const unreadSenders = (
  unread: ReadonlyArray<UserInput>,
  ...orchestrators: ReadonlyArray<ThreadId | undefined>
): ReadonlyArray<"user" | "orchestrator"> => {
  const user = unread.some((input) => input.author === "user");
  const orchestrator = unread.some(
    (input) => input.origin !== undefined && orchestrators.includes(input.origin.threadId),
  );
  return [...(user ? ["user" as const] : []), ...(orchestrator ? ["orchestrator" as const] : [])];
};

export const makeWorkers = (kit: OrchestrationKit, deps: WorkersDeps) => {
  const {
    requireAuthority,
    app,
    rosterFor,
    findThread,
    listeningWorkspace,
    store,
    hosts,
    updateMemo,
    holdTimers,
    orchestrationChanged,
    updateOutbox,
    signals,
    readOutbox,
    runtimes,
    findWorkspace,
  } = kit;
  const { survey, wakeFor } = deps;

  const listWorkers: OrchestrationShape["listWorkers"] = (callerId, options) =>
    Effect.gen(function* () {
      const { thread, state } = yield* requireAuthority("list_workers", callerId);
      const found = yield* survey(state, false);
      const ownWakes = wakesOf(found.outbox, thread.id);
      const machines = kit.joinedMachines();
      const own = orchestratorsMachine(thread);
      const ledger = ledgerOf({
        state,
        features: filterWorkers(
          visibleFeatures(found.features, (threadId) => found.lastActivityAt.get(threadId) ?? 0, {
            includeArchived:
              options.includeArchived === true || options.states?.includes("archived") === true,
            since: options.since,
          }),
          options,
        ),
        groups:
          options.includeArchived === true || options.states?.includes("archived") === true
            ? found.groups
            : found.groups.filter((group) => group.state !== "archived"),
        budget: found.budget,
        orchestratorEdits: found.outbox.orchestratorEdits,
        held: heldOf(found.outbox),
        questions: ledgerQuestions(found.outbox),
        now: found.now,
      });
      const sharers = machineSharers(
        found.features.flatMap((feature) => feature.workers),
        found.workers,
      );
      const here = yield* rosterFor(thread, state.charter, own);
      const agents = new Set([
        ...found.agents,
        ...here.roster.filter((m) => m.profileId === undefined).map((m) => m.agent),
      ]);
      return {
        ...ledger,
        budget: {
          ...ledger.budget,
          limits: usageWindows(found.readings, agents, found.now, here.roster, found.holds),
        },
        features: ledger.features.map((feature) => ({
          ...feature,
          workers: withMachines(feature.workers, machines, sharers),
        })),
        ...(ownWakes.length === 0 ? {} : { wakes: ownWakes }),
        ...(app === undefined ? {} : { app }),
        ...machinesListed(
          machinesForOrchestrator(machines, {
            own,
            ownOwner: own === undefined ? undefined : kit.ownerOf(own),
            headless: kit.headless !== undefined,
            inUse: new Set(
              ledger.features.flatMap((feature) =>
                feature.workers.flatMap((worker) =>
                  worker.hostId === undefined ? [] : [worker.hostId],
                ),
              ),
            ),
          }),
          sharers,
        ),
        autonomy: autonomyOf(state.charter),
        workerModels: rosterOf(here.roster, here.unavailable, here.catalogue),
        ...(yield* orchestratorSlot(thread, state)),
      };
    });

  const orchestratorSlot = (thread: Thread, state: WorkspaceState) =>
    Effect.gen(function* () {
      const slot = state.charter.orchestratorModel ?? defaultSlotOf(yield* store.getSettings);
      if (slot === undefined || isPinned(slot)) return {};
      const here = yield* slotHereNow(hosts, slot);
      const runsOn = [
        workerModelLabel(thread.model),
        ...(thread.model.variant === undefined ? [] : [thread.model.variant]),
      ].join(" · ");
      return {
        orchestratorModel: {
          follows: `tier:${slot.tier}${slot.agent === undefined ? "" : `:${slot.agent}`}`,
          runsOn,
          ...(here.missing === undefined ? {} : { unavailable: here.missing }),
        },
      };
    });

  const recordReport: OrchestrationShape["recordReport"] = (workerId, input) =>
    Effect.gen(function* () {
      const worker = yield* findThread(workerId);
      const state = worker === undefined ? undefined : yield* listeningWorkspace(worker);
      if (worker === undefined || state === undefined) return undefined;
      const unreadFrom =
        input.state === "done"
          ? unreadSenders(
              yield* runtimes.unreadInput(workerId),
              worker.spawnedBy?.threadId,
              state.workspace.orchestratorThreadId,
            )
          : [];
      const report: WorkerReport = {
        threadId: workerId,
        state: input.state,
        summary: redactText(input.summary),
        ...(input.evidence === undefined
          ? {}
          : {
              evidence: {
                headSha: input.evidence.headSha,
                gate: redactText(input.evidence.gate).slice(0, 160),
                ...(input.evidence.pr === undefined
                  ? {}
                  : { pr: redactText(input.evidence.pr).slice(0, 200) }),
                nextStep: redactText(input.evidence.nextStep).slice(0, 240),
              },
            }),
        ...(input.prUrl === undefined ? {} : { prUrl: redactText(input.prUrl) }),
        ...(input.interface === undefined ? {} : { interface: redactText(input.interface) }),
        ...(input.learned === undefined ? {} : { learned: redactText(input.learned) }),
        ...(input.verify === undefined ? {} : { verify: input.verify }),
        ...(input.shared === undefined ? {} : { shared: input.shared }),
        ...(unreadFrom.length === 0 ? {} : { unreadFrom }),
        at: yield* Clock.currentTimeMillis,
      };
      yield* store.addWorkerReport(state.workspace.id, report);
      yield* updateMemo(state.workspace.id, workerId, ({ unreadAtTurnEnds: _, ...memo }) => ({
        ...memo,
        userIntervened: false,
        ...(unreadFrom.length === 0
          ? { reportInTurn: true }
          : { reportInTurn: false, unreadAtTurnEnds: memo.turnEnds }),
      }));
      yield* FiberMap.remove(holdTimers, workerId);
      yield* orchestrationChanged(state.workspace.id);
      yield* wakeFor(
        state.workspace.id,
        { type: "report", worker: worker.title, state: input.state },
        worker,
      );
      return report;
    });

  const endHold = (workspaceId: WorkspaceId, worker: Thread) =>
    Effect.gen(function* () {
      yield* FiberMap.remove(holdTimers, worker.id);
      const ended = yield* updateOutbox(workspaceId, (outbox) => {
        const memo = outbox.workers[worker.id];
        if (memo?.userIntervened !== true) return [outbox, false];
        const note = `"${inlineText(worker.title)}" [thread ${worker.id}] sat idle ${USER_HOLD_IDLE_MS / 60_000} minutes after the user last wrote to it, so they are likely done talking to it.`;
        return [
          withNotes(
            {
              ...outbox,
              workers: { ...outbox.workers, [worker.id]: { ...memo, userIntervened: false } },
            },
            [note],
          ),
          true,
        ];
      });
      if (!ended) return;
      yield* store.appendOrchestrationEvent(workspaceId, {
        at: yield* Clock.currentTimeMillis,
        kind: "released",
        data: { threadId: worker.id, by: "lapsed" },
      });
      yield* orchestrationChanged(workspaceId);
    });

  const armHold = (threadId: ThreadId, afterMs: number) =>
    FiberMap.run(
      holdTimers,
      threadId,
      Effect.sleep(Duration.millis(Math.max(0, afterMs))).pipe(
        Effect.andThen(signals.offer({ type: "holdDue", threadId })),
      ),
    ).pipe(Effect.asVoid);

  const armHolds = (state: WorkspaceState, threads: ReadonlyArray<Thread>) =>
    Effect.gen(function* () {
      const { workers } = yield* readOutbox(state.workspace.id);
      for (const worker of workersOf(threads, state)) {
        const memo = workers[worker.id];
        const lapsesAt = memo === undefined ? undefined : userHoldLapsesAt(memo);
        if (lapsesAt !== undefined) {
          yield* armHold(worker.id, lapsesAt - (yield* Clock.currentTimeMillis));
        }
      }
    });

  const onHoldDue = (threadId: ThreadId) =>
    Effect.gen(function* () {
      const thread = yield* findThread(threadId);
      const state = thread === undefined ? undefined : yield* listeningWorkspace(thread);
      if (thread === undefined || state === undefined) return;
      const memo = (yield* readOutbox(state.workspace.id)).workers[threadId];
      const lapsesAt = memo === undefined ? undefined : userHoldLapsesAt(memo);
      if (lapsesAt === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      if (now < lapsesAt) return yield* armHold(threadId, lapsesAt - now);
      const status = yield* runtimes
        .status(threadId)
        .pipe(Effect.orElseSucceed((): WorkerFacts["status"] => "cold"));
      if (status !== "idle" && status !== "cold" && status !== "error") return;
      yield* endHold(state.workspace.id, thread);
    });

  const allowsAtFull: OrchestrationShape["fullAutonomyAllows"] = (callerId, targetId) =>
    Effect.gen(function* () {
      const caller = yield* findThread(callerId);
      const target = yield* findThread(targetId);
      if (caller === undefined || target === undefined) return false;
      const state = yield* findWorkspace(caller.workspaceId);
      return fullAutonomyAllows({
        caller,
        target,
        workspace: state?.workspace,
        charter: state?.charter,
        paused: state?.paused !== undefined || pausedFeatureOf(state, target) !== undefined,
      });
    }).pipe(Effect.catchCause(() => Effect.succeed(false)));

  const allowsCoordination: OrchestrationShape["coordinationAllows"] = (callerId, targetId) =>
    Effect.gen(function* () {
      const caller = yield* findThread(callerId);
      const target = yield* findThread(targetId);
      if (caller === undefined || target === undefined) return false;
      const state = yield* findWorkspace(caller.workspaceId);
      return coordinationAllows({
        caller,
        target,
        workspace: state?.workspace,
        paused: state?.paused !== undefined || pausedFeatureOf(state, target) !== undefined,
      });
    }).pipe(Effect.catchCause(() => Effect.succeed(false)));

  const workerMergesOwn: OrchestrationShape["workerMergesOwn"] = (callerId) =>
    Effect.gen(function* () {
      const thread = yield* findThread(callerId);
      if (thread === undefined) return false;
      const state = yield* listeningWorkspace(thread);
      return workerMergesOwnAtFull({
        thread,
        workspace: state?.workspace,
        charter: state?.charter,
        paused: state?.paused !== undefined || pausedFeatureOf(state, thread) !== undefined,
      });
    }).pipe(Effect.catchCause(() => Effect.succeed(false)));

  return {
    listWorkers,
    recordReport,
    armHold,
    armHolds,
    onHoldDue,
    allowsAtFull,
    allowsCoordination,
    workerMergesOwn,
  };
};

/** What `makeWorkers` makes, for the parts whose `deps` take some of it. */
export type Workers = ReturnType<typeof makeWorkers>;
