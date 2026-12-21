import { type AgentSession, isSteerUnconfirmed } from "@gram/agents";
import type { UserInput } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import type { HostSessionsService } from "./sessions.ts";

const ENDED_AFTER_STEER = new HostFailed({
  message: "The session ended during the steer.",
  steerUnconfirmed: true,
});

/**
 * Runs a `host.sessions.steer` call on `session`, treating an omitted `interrupt` flag from a
 * legacy server as `{ interrupt: true }` for Antigravity so legacy cancel-and-restart is kept.
 */
export const steerHostSession = (
  session: AgentSession,
  input: UserInput,
  interrupt: boolean | undefined,
): Effect.Effect<void> =>
  session.steer(
    input,
    (interrupt ?? session.antigravityConversationId !== undefined)
      ? { interrupt: true }
      : undefined,
  );

const unconfirmedAsHostFailed = <E>(
  steer: Effect.Effect<void, E>,
): Effect.Effect<void, E | HostFailed> =>
  steer.pipe(
    Effect.catchDefect((defect) =>
      isSteerUnconfirmed(defect)
        ? Effect.fail(new HostFailed({ message: defect.message, steerUnconfirmed: true }))
        : Effect.die(defect),
    ),
  );

/**
 * Steers the session under `handle` with `input`, once per `deliveryId` when given. It fails
 * `steerUnconfirmed` when the agent may have it: its steer died `SteerUnconfirmed`, or the session
 * closed once it was handed over.
 */
export const steerDelivered = (
  sessions: Pick<HostSessionsService, "session" | "deliver">,
  handle: string,
  deliveryId: string | undefined,
  input: UserInput,
  interrupt: boolean | undefined,
): Effect.Effect<void, HostFailed> => {
  const steer = (session: AgentSession) => steerHostSession(session, input, interrupt);
  return unconfirmedAsHostFailed(
    deliveryId === undefined
      ? Effect.flatMap(sessions.session(handle), steer)
      : sessions.deliver(handle, deliveryId, steer, ENDED_AFTER_STEER),
  );
};
