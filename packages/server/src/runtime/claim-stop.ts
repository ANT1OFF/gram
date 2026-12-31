import { stopNote, type CutOffBy } from "@gram/agents";
import { MessageId, type TurnId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import type { MessageQueue } from "./message-queue.ts";
import type { Runtime, StopClaim } from "./runtime-state.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import type { TurnLifecycle, TurnLifecycleDeps } from "./turn-lifecycle.ts";

type InterruptOptions = NonNullable<Parameters<ThreadRuntimesShape["interrupt"]>[1]>;

/** Claims the exact session lifetime or turn under the lock, before its first or next send. */
export const makeClaimStop =
  ({
    sessions,
    persistQueue,
    openTurn,
    finishTurn,
    setStatus,
    clearPendingRequests,
  }: Pick<TurnLifecycleDeps, "sessions" | "clearPendingRequests"> &
    Pick<TurnLifecycle, "openTurn" | "finishTurn" | "setStatus"> &
    Pick<MessageQueue, "persistQueue">) =>
  (
    rt: Runtime,
    { turnId, by, launch: stopsLaunch }: InterruptOptions = {},
  ): Effect.Effect<StopClaim | undefined> =>
    Effect.gen(function* () {
      const launch = rt.launch;
      if (turnId !== undefined && turnId !== (rt.turn?.id ?? launch?.turnId)) return undefined;
      if (rt.turn === undefined && launch !== undefined && (stopsLaunch ?? by !== undefined)) {
        if (turnId === undefined && rt.status !== "starting" && !rt.activeWorktreeHook)
          return undefined;
        const opening = FiberMap.getUnsafe(sessions, rt.threadId);
        if (Option.isNone(opening)) return undefined;
        rt.stopping = "interrupt";
        rt.reopenOnIdle = false;
        rt.launch = undefined;
        rt.actors.delete(launch.id);
        yield* persistQueue(rt);
        const { turn } = yield* openTurn(rt, launch.turnId);
        turn.stoppedLaunch = MessageId.make(launch.id);
        hold(rt, turn.id, by);
        yield* finishTurn(rt, "interrupted", "sessionExit");
        yield* setStatus(rt, "idle");
        return { opening: Fiber.interrupt(opening.value), turn };
      }
      if (rt.session === undefined) return undefined;
      if (rt.turn === undefined) return { background: rt.session };
      yield* clearPendingRequests(rt, "stop-requested");
      hold(rt, rt.turn.id, by);
      return { session: rt.session, turn: rt.turn };
    });

const hold = (rt: Runtime, id: TurnId, by?: CutOffBy) => {
  if (by !== undefined) rt.stopNote = stopNote(by);
  rt.stopAsked = id;
  rt.stopsPending = (rt.stopsPending ?? 0) + 1;
};
