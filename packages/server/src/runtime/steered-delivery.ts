import type { AgentSession, SteerUnconfirmed } from "@gram/agents";
import type { InvalidState, UserInput } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { Dispatch } from "./runtime-observer.ts";
import type { Runtime, SteeredKey, Turn } from "./runtime-state.ts";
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
    still: () => boolean,
  ) => Effect.Effect<boolean, InvalidState | SteerUnconfirmed>;
  /** Sends what waits, as the thread now stands. */
  readonly pump: (rt: Runtime) => Effect.Effect<void>;
}

/**
 * The request under `key` was replaced or cancelled: its delivery isn't steered any more if it
 * wasn't yet, and one the agent refuses, or whose turn it ends in error, doesn't wait again.
 */
export const supersedeSteered = (rt: Runtime, key: string) => {
  for (const steered of [rt.steeredDelivery, rt.carrying?.steered])
    if (steered?.key === key) steered.superseded = true;
};

/**
 * Puts a delivery the agent didn't get back under its key, where it was: behind those that waited
 * ahead of it and ahead of those asked for after it.
 */
export const waitAgain = (rt: Runtime, { key, ahead }: SteeredKey, delivery: SystemDelivery) => {
  const waiting = [...rt.deliveries];
  const later = waiting.findIndex(([other]) => !ahead.has(other));
  waiting.splice(later < 0 ? waiting.length : later, 0, [key, delivery]);
  rt.deliveries.clear();
  for (const [other, each] of waiting) rt.deliveries.set(other, each);
};

/**
 * Steers the first waiting delivery that asks for it into the running turn. The thread's lock is let
 * go while the agent decides, so the delivery is settled by what the thread is by then: refused, it
 * waits again under its key unless a later request replaced or cancelled it; taken by a turn that
 * the host ended meanwhile, it fails back to its requester, as one that turn carried would have.
 * One the agent may have taken fails back too, and no other goes into that turn. A requester that
 * stops waiting changes none of this: a delivery is settled whether or not it still listens.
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
    delivery: SystemDelivery,
    out: SteeredKey,
    taken: boolean | undefined,
  ) =>
    Effect.gen(function* () {
      const over = rt.turn !== turn;
      if (taken === true && !over) {
        rt.carrying = { turnId: turn.id, delivery, steered: out };
        return;
      }
      if (taken !== false) {
        if (!over) turn.unconfirmedDelivery = true;
        const lost = rt.session === undefined ? "sessionExit" : "recovered";
        yield* dispatch(
          rt.threadId,
          "system delivery failed",
          delivery.failed(turn.id, taken === undefined ? "sendFailed" : lost),
        );
      } else if (!out.superseded) waitAgain(rt, out, delivery);
      if (over) yield* sendWaiting(rt);
    });

  return (rt: Runtime): Effect.Effect<void> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const session = rt.session;
        const turn = rt.turn;
        if (
          session === undefined ||
          turn === undefined ||
          turn.idleCompaction !== undefined ||
          turn.unconfirmedDelivery === true ||
          rt.capabilities?.steer !== true ||
          rt.carrying !== undefined ||
          rt.steering !== undefined ||
          rt.steeredDelivery !== undefined ||
          rt.queue.length > 0 ||
          (yield* queueHeld(rt))
        )
          return;
        const ahead = new Set<string>();
        for (const [key, delivery] of rt.deliveries) {
          if (delivery.steer !== true) {
            ahead.add(key);
            continue;
          }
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
          const out: SteeredKey = { key, ahead, superseded: false };
          let sent = false;
          const still = () => (sent = !out.superseded && !rt.closing);
          rt.steeredDelivery = out;
          const taken = yield* restore(
            steer(rt, session, turn, { ...built.value, author: "server" }, still),
          ).pipe(
            Effect.catchDefect(() => Effect.succeed(false)),
            Effect.catchTag("SteerUnconfirmed", () => Effect.succeed(undefined)),
            Effect.catch(() => Effect.succeed(false)),
            Effect.catchCause(() => Effect.succeed(sent ? undefined : false)),
          );
          rt.steeredDelivery = undefined;
          return yield* settle(rt, turn, delivery, out, taken);
        }
      }),
    );
};
