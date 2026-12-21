import type { AgentSession, SteerUnconfirmed } from "@gram/agents";
import type { InvalidState, UserInput } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { Dispatch } from "./runtime-observer.ts";
import type { Runtime, Turn } from "./runtime-state.ts";
import type { SystemDelivery } from "./system-delivery.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";

export interface SteeredDeliveryDeps {
  readonly dispatch: Dispatch;
  readonly queueHeld: (rt: Runtime) => Effect.Effect<boolean>;
  readonly failPendingDeliveries: TurnLifecycle["failPendingDeliveries"];
  readonly steer: (
    rt: Runtime,
    session: AgentSession,
    turn: Turn,
    input: UserInput,
  ) => Effect.Effect<boolean, InvalidState | SteerUnconfirmed>;
  /** Sends what waits, as the thread now stands. */
  readonly pump: (rt: Runtime) => Effect.Effect<void>;
}

/**
 * The request under `key` was replaced or cancelled: if its delivery is out on a steer, the agent
 * refusing it no longer puts it back to wait.
 */
export const supersedeSteered = (rt: Runtime, key: string) => {
  if (rt.steeredDelivery?.key === key) rt.steeredDelivery.superseded = true;
};

/**
 * Steers the first waiting delivery that asks for it into the running turn. The thread's lock is let
 * go while the agent decides, so the delivery is settled by what the thread is by then: refused, it
 * waits again under its key unless a later request replaced or cancelled it; taken by a turn that
 * the host ended meanwhile, it fails back to its requester, as one that turn carried would have.
 */
export const makeSteerDeliveries = ({
  dispatch,
  queueHeld,
  failPendingDeliveries,
  steer,
  pump,
}: SteeredDeliveryDeps) => {
  const sendWaiting = (rt: Runtime) =>
    Effect.suspend(() => {
      if (rt.closing || rt.status === "ended") return failPendingDeliveries(rt, "ended");
      if (rt.status === "error" && rt.session === undefined)
        return failPendingDeliveries(rt, "error");
      return pump(rt);
    });

  const settle = (
    rt: Runtime,
    turn: Turn,
    key: string,
    delivery: SystemDelivery,
    { taken, superseded }: { readonly taken: boolean | undefined; readonly superseded: boolean },
  ) =>
    Effect.gen(function* () {
      const over = rt.turn !== turn;
      if (taken === true && !over) {
        rt.carrying = { turnId: turn.id, delivery, steered: { key } };
        return;
      }
      if (taken !== false) {
        const lost = rt.session === undefined ? "sessionExit" : "recovered";
        yield* dispatch(
          rt.threadId,
          "system delivery failed",
          delivery.failed(turn.id, taken === undefined ? "sendFailed" : lost),
        );
        return yield* sendWaiting(rt);
      }
      if (!superseded) rt.deliveries.set(key, delivery);
      if (over) yield* sendWaiting(rt);
    });

  return (rt: Runtime): Effect.Effect<void> =>
    Effect.gen(function* () {
      const session = rt.session;
      const turn = rt.turn;
      if (
        session === undefined ||
        turn === undefined ||
        turn.idleCompaction !== undefined ||
        rt.capabilities?.steer !== true ||
        rt.carrying !== undefined ||
        rt.steering !== undefined ||
        rt.steeredDelivery !== undefined ||
        rt.queue.length > 0 ||
        (yield* queueHeld(rt))
      )
        return;
      for (const [key, delivery] of rt.deliveries) {
        if (delivery.steer !== true) continue;
        rt.deliveries.delete(key);
        const built = yield* Effect.exit(
          delivery.build(turn.id, {
            status: rt.status,
            background: rt.background.length,
            subagentsRunning: rt.activity.subagentsRunning,
            waiting: rt.deliveries.size,
          }),
        );
        if (Exit.isFailure(built)) {
          yield* Effect.logWarning("system delivery build failed").pipe(
            Effect.annotateLogs({ threadId: rt.threadId, key, cause: Cause.pretty(built.cause) }),
          );
          yield* dispatch(
            rt.threadId,
            "system delivery failed",
            delivery.failed(undefined, "buildFailed"),
          );
          continue;
        }
        if (built.value === undefined) continue;
        const out = { key, superseded: false };
        rt.steeredDelivery = out;
        const taken = yield* steer(rt, session, turn, { ...built.value, author: "server" }).pipe(
          Effect.catchDefect(() => Effect.succeed(false)),
          Effect.catchTag("SteerUnconfirmed", () => Effect.succeed(undefined)),
          Effect.catch(() => Effect.succeed(false)),
          Effect.ensuring(Effect.sync(() => void (rt.steeredDelivery = undefined))),
        );
        return yield* settle(rt, turn, key, delivery, { taken, superseded: out.superseded });
      }
    });
};
