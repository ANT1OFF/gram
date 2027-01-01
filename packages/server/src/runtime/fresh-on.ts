import { randomUUID } from "node:crypto";
import {
  InvalidState,
  type ModelRef,
  type Thread,
  type ThreadId,
  type ThreadNotFound,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { AgentHosts } from "./agent-hosts.ts";
import { AGENT_NAMES } from "./agent-names.ts";
import { checkFreshTarget } from "./agent-switch.ts";
import type { makeFactsOf } from "./thread-facts.ts";
import { inBackground } from "./working-threads.ts";
import { type GetRuntime, locked, type Runtime } from "./runtime-state.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";

export interface StartFreshOnDeps {
  readonly store: ThreadStoreShape;
  readonly hosts: AgentHosts["Service"];
  readonly getRuntime: GetRuntime;
  readonly drainQueue: (rt: Runtime) => Effect.Effect<void>;
  readonly freshSession: ThreadRuntimesShape["freshSession"];
  readonly emitChunk: ThreadRuntimesShape["emitChunk"];
  readonly factsOf: ReturnType<typeof makeFactsOf>;
}

const FACTS_WITHIN = Duration.seconds(10);

/** `ThreadRuntimesShape.startFreshOn`; with `backup`, Gram's own move off a provider that stopped. */
export const makeStartFreshOn = ({
  store,
  hosts,
  getRuntime,
  drainQueue,
  freshSession,
  emitChunk,
  factsOf,
}: StartFreshOnDeps) => {
  const startFreshOn = (
    threadId: ThreadId,
    model: ModelRef,
    backup?: "limit" | "outage",
  ): Effect.Effect<Thread, ThreadNotFound | InvalidState> =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId);
      const to = AGENT_NAMES[model.agent];
      if (thread.role === "orchestrator")
        return yield* new InvalidState({
          threadId,
          message: "The orchestrator starts fresh from its own Fresh session or Settings.",
        });
      if (
        thread.model.agent === model.agent &&
        thread.model.model === model.model &&
        thread.model.profileId === model.profileId
      )
        return yield* new InvalidState({ threadId, message: `This thread already runs on it.` });
      if (thread.parked)
        return yield* new InvalidState({
          threadId,
          message: "Unarchive this thread before starting it fresh.",
        });
      if (thread.sessionSwitch !== undefined)
        return yield* new InvalidState({
          threadId,
          message: "Resolve this thread's switch before starting it fresh.",
        });
      const rt = yield* getRuntime(threadId);
      if (
        rt.turn !== undefined ||
        (rt.status !== "idle" && rt.status !== "cold" && rt.status !== "error")
      )
        return yield* new InvalidState({
          threadId,
          message: "Wait for this turn to finish, or stop it, then start fresh.",
        });
      if (backup !== undefined && thread.model.profileId !== undefined)
        return yield* new InvalidState({
          threadId,
          message: "A backup cannot leave the thread's gateway.",
        });
      if (inBackground(rt))
        return yield* new InvalidState({
          threadId,
          message: `${AGENT_NAMES[thread.model.agent]} still has background work running.`,
        });
      yield* checkFreshTarget(store, hosts, model, thread);
      if (thread.mode === "plan" && model.agent !== thread.model.agent) {
        const host = yield* hosts
          .get(model.agent)
          .pipe(Effect.mapError((e) => new InvalidState({ threadId, message: e.message })));
        if (!host.capabilities.planMode)
          return yield* new InvalidState({
            threadId,
            message: `${to} can't keep this thread's Plan mode. Finish the plan first.`,
          });
      }
      const clearWait = backup === undefined && model.agent !== thread.model.agent;
      const dropBackup = backup === undefined && !clearWait;
      const facts =
        model.agent === thread.model.agent
          ? undefined
          : yield* factsOf(thread).pipe(
              Effect.timeout(FACTS_WITHIN),
              Effect.orElseSucceed(() => undefined),
            );
      const previous = yield* freshSession(threadId, model, {
        carryTurns: true,
        ...(facts === undefined ? {} : { facts }),
        clearWait,
        dropBackup,
      });
      if (clearWait) yield* locked(rt, drainQueue(rt));
      yield* emitChunk(threadId, {
        type: "data-handoff",
        id: randomUUID(),
        data: {
          reason: "user",
          ...(previous === undefined ? {} : { previousAgentSessionId: previous }),
          agent: model.agent,
          model: model.model,
          previousAgent: thread.model.agent,
          previousModel: thread.model.model,
          ...(backup === undefined ? {} : { backup }),
          at: yield* Clock.currentTimeMillis,
        },
      }).pipe(Effect.ignore);
      return yield* store.getThread(threadId);
    });
  return startFreshOn;
};
