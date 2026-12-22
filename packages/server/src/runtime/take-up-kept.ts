import type { AgentSession } from "@gram/agents";
import type { AgentEvent, AgentUnavailable, Thread, ThreadId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { openCostSession, resumeCostSession } from "./cost-ledger.ts";
import type { KeptSessionsShape } from "./kept-sessions.ts";
import { type GetRuntime, type Runtime, locked } from "./runtime-state.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";

/** What a session taken up at rest says first, so its thread goes on with what is queued. */
export const SETTLED: AgentEvent = { type: "status", status: "idle" };

/**
 * Takes up every session the Gram before this one left running, its thread's open turn with it. A
 * turn whose message that Gram never heard was taken is closed instead: the message is still queued,
 * and goes again under its own id, which the host takes once. A session that can't open ends the
 * turn.
 */
export const takeUpKeptSessions = ({
  kept,
  store,
  getRuntime,
  openTurn,
  finishTurn,
  failUnavailable,
  openSession,
}: {
  readonly kept: KeptSessionsShape;
  readonly store: Pick<ThreadStoreShape, "getThread" | "lastTurn" | "endTurn">;
  readonly getRuntime: GetRuntime;
  readonly openSession: (rt: Runtime, thread: Thread) => Effect.Effect<void, AgentUnavailable>;
} & Pick<TurnLifecycle, "openTurn" | "finishTurn" | "failUnavailable">): Effect.Effect<void> =>
  Effect.forEach(
    [...kept.survivors],
    (threadId) =>
      Effect.gen(function* () {
        const rt = yield* getRuntime(threadId);
        const thread = yield* store.getThread(threadId);
        yield* locked(
          rt,
          Effect.gen(function* () {
            const open = yield* store.lastTurn(threadId);
            if (open !== undefined && open.endedAt === undefined) {
              if (rt.queue.some((item) => item.turnId === open.id))
                yield* store.endTurn(open.id, {
                  endedAt: yield* Clock.currentTimeMillis,
                  reason: "interrupted",
                });
              else yield* openTurn(rt, open.id, { startedAt: open.startedAt });
            }
            yield* openSession(rt, thread).pipe(
              Effect.tapCause(() => finishTurn(rt, "error", "sessionExit")),
              Effect.tapErrorTag("AgentUnavailable", (error) => failUnavailable(rt, error)),
            );
          }),
        );
        yield* Effect.logInfo("took up a session kept running after Gram quit").pipe(
          Effect.annotateLogs({ threadId }),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't take up a session kept running after Gram quit").pipe(
            Effect.annotateLogs({ threadId, cause: Cause.pretty(cause) }),
            Effect.andThen(kept.discard(threadId)),
          ),
        ),
      ),
    { discard: true },
  );

/** Starts counting the cost of the session `rt` just opened, or took up (`reattached`). */
export const countCost = (
  kept: Pick<KeptSessionsShape, "costAt" | "noteCost">,
  rt: Pick<Runtime, "threadId" | "cost">,
  reattached: boolean,
): void => {
  if (reattached) resumeCostSession(rt.cost, kept.costAt(rt.threadId));
  else openCostSession(rt.cost);
  kept.noteCost(rt.threadId, rt.cost);
};

/**
 * `handle`, handling `session`'s event number `count`: a turn it ends confirms the event at once,
 * before the next queued message goes. A Gram stopped while that message goes would otherwise leave
 * the turn's end to be replayed into the message's own turn.
 */
export const handling = <A, E, R>(
  rt: Pick<Runtime, "confirmEvent">,
  session: Pick<AgentSession, "handled">,
  count: number,
  handle: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    rt.confirmEvent = () => session.handled?.(count);
    return handle;
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        rt.confirmEvent = undefined;
      }),
    ),
  );

/** Gives a thread's survivor up when its session failed with nothing having taken it up. */
export const giveUpUntaken = (
  kept: Pick<KeptSessionsShape, "giveUp">,
  threadId: ThreadId,
  exit: Exit.Exit<unknown, unknown>,
  shuttingDown: boolean,
): Effect.Effect<void> =>
  Exit.isFailure(exit) && !shuttingDown ? kept.giveUp(threadId) : Effect.void;
