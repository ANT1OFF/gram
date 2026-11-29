import type { AgentUnavailable, ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import {
  afterMachineRestart,
  MACHINE_RESTART_CONTINUATIONS,
  recentContinuations,
  type AfterMachineRestart,
} from "./machine-restart.ts";
import type { Runtime } from "./runtime-state.ts";

/** Automatic continuations after a session ends, under one per-thread budget. */
export const makeSessionContinuations = (
  store: Pick<ThreadStoreShape, "getThread" | "listRequests">,
  isShuttingDown: () => boolean,
) => {
  const sessionContinuations = new Map<ThreadId, ReadonlyArray<number>>();

  const waitingOnUser = (rt: Runtime) =>
    Effect.gen(function* () {
      return (
        rt.status === "needsApproval" ||
        rt.status === "needsInput" ||
        (yield* store.listRequests(rt.threadId)).length > 0
      );
    });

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
      const { next, recent } = afterMachineRestart({
        machine,
        moved,
        turnCut,
        turnOpen: turn !== undefined,
        stopAsked:
          turn !== undefined && (rt.stopAsked === turn.id || rt.stopAtBoundary === turn.id),
        queued: rt.queue.length > 0 || rt.deliveries.size > 0,
        waitingOnUser: yield* waitingOnUser(rt),
        recent: sessionContinuations.get(rt.threadId) ?? [],
        now: yield* Clock.currentTimeMillis,
      });
      sessionContinuations.set(rt.threadId, recent);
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
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const recent = recentContinuations(sessionContinuations.get(threadId) ?? [], now);
      if (recent.length >= maximum) return false;
      sessionContinuations.set(threadId, [...recent, now]);
      return true;
    });

  const forExit = (
    rt: Runtime,
    stopping: Runtime["stopping"],
    exit: Exit.Exit<void, AgentUnavailable>,
    turnCut: boolean,
  ) =>
    Effect.gen(function* () {
      const restart = yield* machineRestartPlan(rt, stopping, exit, turnCut);
      if (restart?.kind === "fail") rt.endedReason = restart.reason;
      const lostMachine =
        restart === undefined && stopping === undefined ? rt.lostMachine : undefined;
      rt.lostMachine = undefined;
      const killed =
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
        restart,
        lostMachine,
        killed,
        recoveredKill,
        recoverLate: eligible && lostMachine !== undefined,
      };
    });

  return { forExit, reserveLate: (id: ThreadId) => spend(id, MACHINE_RESTART_CONTINUATIONS) };
};
