import type { AgentUnavailable, ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { leftToItsPeople } from "../orchestration/service/cut-threads.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import {
  afterMachineRestart,
  MACHINE_RESTART_CONTINUATIONS,
  type AfterMachineRestart,
} from "./machine-restart.ts";
import type { ContinuationBudgetShape } from "./continuation-budget.ts";
import type { KeptCards } from "./kept-cards.ts";
import type { Runtime } from "./runtime-state.ts";
import { inBackground } from "./working-threads.ts";

const parked = (store: Pick<ThreadStoreShape, "getThread">, rt: Runtime) =>
  store.getThread(rt.threadId).pipe(
    Effect.map((thread) => thread.parked),
    Effect.orElseSucceed(() => false),
  );

/**
 * Whether the thread is archived with nothing for its agent but Gram's own notices, which an
 * archived thread holds until it is brought back: nothing to open its session for. A message
 * somebody sent it opens it all the same.
 */
export const leftArchived = (store: Pick<ThreadStoreShape, "getThread">, rt: Runtime) => {
  const head = rt.queue[0];
  return rt.launch !== undefined ||
    rt.deliveries.size > 0 ||
    (head !== undefined && !rt.noticeKeys.has(head.id))
    ? Effect.succeed(false)
    : parked(store, rt);
};

/** Automatic continuations after a session ends, under one per-thread budget. */
export const makeSessionContinuations = (
  store: Pick<
    ThreadStoreShape,
    "getOutbox" | "getThread" | "lastTurn" | "listRequests" | "listWorkspaces" | "wakeStopOf"
  >,
  isShuttingDown: () => boolean,
  budget: ContinuationBudgetShape,
  holdCards: KeptCards["hold"],
) => {
  const waitingOnUser = (rt: Runtime) =>
    Effect.gen(function* () {
      return (
        rt.status === "needsApproval" ||
        rt.status === "needsInput" ||
        (yield* store.listRequests(rt.threadId)).length > 0
      );
    });

  const backgroundCut = (rt: Runtime) =>
    rt.turn === undefined && inBackground(rt)
      ? store.getThread(rt.threadId).pipe(
          Effect.flatMap((thread) => leftToItsPeople(store, thread)),
          Effect.map((left) => !left),
          Effect.orElseSucceed(() => false),
        )
      : Effect.succeed(false);

  const machineRestartPlan = (
    rt: Runtime,
    stopping: Runtime["stopping"],
    exit: Exit.Exit<void, AgentUnavailable>,
    turnCut: boolean,
  ): Effect.Effect<AfterMachineRestart | undefined> =>
    Effect.gen(function* () {
      const machine = rt.restartedMachine;
      const moved = rt.machineMoved === true;
      rt.restartedMachine = undefined;
      rt.machineMoved = undefined;
      if (
        machine === undefined ||
        stopping !== undefined ||
        Exit.isFailure(exit) ||
        isShuttingDown() ||
        rt.closing
      )
        return undefined;
      const turn = rt.turn;
      const now = yield* Clock.currentTimeMillis;
      const { next, recent } = afterMachineRestart({
        machine,
        moved,
        turnCut,
        backgroundCut: yield* backgroundCut(rt),
        turnOpen: turn !== undefined,
        stopAsked:
          turn !== undefined && (rt.stopAsked === turn.id || rt.stopAtBoundary === turn.id),
        queued: rt.queue.length > 0 || rt.deliveries.size > 0,
        waitingOnUser: yield* waitingOnUser(rt),
        archived: turnCut ? yield* parked(store, rt) : yield* leftArchived(store, rt),
        recent: budget.recent(rt.threadId, now),
        now,
      });
      budget.keep(rt.threadId, recent);
      yield* Effect.logInfo("a joined machine restarted under a session").pipe(
        Effect.annotateLogs({ threadId: rt.threadId, outcome: next.kind, moved }),
      );
      return next;
    });

  const canContinue = (rt: Runtime) =>
    Effect.gen(function* () {
      const turn = rt.turn;
      if (
        turn === undefined ||
        turn.idleCompaction !== undefined ||
        rt.closing ||
        isShuttingDown() ||
        rt.stopAsked === turn.id ||
        rt.stopAtBoundary === turn.id ||
        (yield* waitingOnUser(rt))
      )
        return false;
      const thread = yield* store.getThread(rt.threadId).pipe(Effect.orDie);
      return !thread.parked && thread.role !== "dream";
    });

  const spend = (threadId: ThreadId, maximum: number) =>
    Effect.map(Clock.currentTimeMillis, (now) => budget.spend(threadId, maximum, now));

  const onlyWaitsForAnswer = (
    rt: Runtime,
    stopping: Runtime["stopping"],
    exit: Exit.Exit<void, AgentUnavailable>,
    turnCut: boolean,
  ) =>
    Effect.gen(function* () {
      if (stopping === "awaitAnswer") return !isShuttingDown();
      const turn = rt.turn;
      if (
        stopping !== undefined ||
        (rt.restartedMachine === undefined && rt.lostMachine === undefined) ||
        Exit.isFailure(exit) ||
        !turnCut ||
        turn === undefined ||
        rt.closing ||
        isShuttingDown() ||
        rt.stopAsked === turn.id ||
        rt.stopAtBoundary === turn.id ||
        (yield* parked(store, rt))
      )
        return false;
      return yield* holdCards(rt.threadId);
    });

  const forExit = (
    rt: Runtime,
    stopping: Runtime["stopping"],
    exit: Exit.Exit<void, AgentUnavailable>,
    turnCut: boolean,
  ) =>
    Effect.gen(function* () {
      const waits = yield* onlyWaitsForAnswer(rt, stopping, exit, turnCut);
      if (waits) {
        yield* Effect.logInfo("a session ended while its turn waits for an answer").pipe(
          Effect.annotateLogs({
            threadId: rt.threadId,
            machine: rt.restartedMachine ?? rt.lostMachine,
          }),
        );
        rt.restartedMachine = undefined;
        rt.machineMoved = undefined;
        rt.lostMachine = undefined;
      }
      const restart = yield* machineRestartPlan(rt, stopping, exit, turnCut);
      if (restart?.kind === "fail") rt.endedReason = restart.reason;
      const lostMachine =
        restart === undefined && stopping === undefined ? rt.lostMachine : undefined;
      rt.lostMachine = undefined;
      const killed =
        !waits &&
        restart === undefined &&
        lostMachine === undefined &&
        stopping === undefined &&
        Exit.isSuccess(exit) &&
        rt.agentKilled
          ? rt.endedReason
          : undefined;
      rt.agentKilled = false;
      const interrupted = turnCut && (killed !== undefined || lostMachine !== undefined);
      const eligible = interrupted && (yield* canContinue(rt));
      const recoveredKill = killed !== undefined && eligible && (yield* spend(rt.threadId, 1));
      if (killed !== undefined && eligible && !recoveredKill)
        rt.endedReason =
          killed + " Gram already continued after a session interruption in the last hour.";
      return {
        waitedFor: waits
          ? new Set((yield* store.listRequests(rt.threadId)).map(({ toolUseId }) => toolUseId))
          : undefined,
        restart,
        lostMachine,
        killed,
        recoveredKill,
        recoverLate: eligible && lostMachine !== undefined,
      };
    });

  return { forExit, reserveLate: (id: ThreadId) => spend(id, MACHINE_RESTART_CONTINUATIONS) };
};
