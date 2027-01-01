import type { LateSessionReconnect } from "@gram/agents";
import { sessionHostOf, type ThreadError, type ThreadId } from "@gram/contracts";
import type { MachineComputeIncident } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { computeRecoveryNote, MACHINE_LOST_KEY, machineLostText } from "./machine-lost.ts";
import {
  type AfterMachineRestart,
  continuationTextOf,
  MACHINE_RESTART_KEY,
} from "./machine-restart.ts";
import { locked, makeQueueItemId, type Runtime } from "./runtime-state.ts";

const AGENT_KILLED_KEY = "agent-killed";

const agentKilledText = (why: string): string =>
  `Note: ${why} Your last turn was interrupted. Check which edits, commands, ` +
  "and external changes finished before you continue. Do not repeat the interrupted " +
  "operation unchanged. If it was resource-intensive, reduce its scope or concurrency. " +
  "If it cannot safely proceed, report what happened and ask for help.";

/** The note a thread goes on with after its session ended: its agent was `killed`, or a restart. */
export const exitNote = (
  killed: string | undefined,
  restart: AfterMachineRestart | undefined,
  incident: MachineComputeIncident | undefined,
): { readonly key: string; readonly text: string } | undefined => {
  if (killed !== undefined) return { key: AGENT_KILLED_KEY, text: agentKilledText(killed) };
  const text = restart?.kind === "continue" ? continuationTextOf(restart) : undefined;
  return text === undefined
    ? undefined
    : { key: MACHINE_RESTART_KEY, text: text + computeRecoveryNote(incident) };
};

/** Prepend a notice to a reopened conversation without resending its original input. */
export const queueContinuation = (rt: Runtime, key: string, text: string) => {
  const id = makeQueueItemId();
  rt.queue.unshift({ id, input: { text, author: "server", wordsFrom: [] } });
  rt.noticeKeys.set(id, key);
  rt.actors.set(id, "server");
};

/** The failed turn already shows its machine was lost. Reopen only after the disk returns. */
export const resumeAfterLateReconnect = (
  rt: Runtime,
  wait: LateSessionReconnect,
  expected: ThreadError,
  ended: Option.Option<Fiber.Fiber<unknown, unknown>>,
  deps: {
    readonly store: Pick<ThreadStoreShape, "getThread">;
    readonly reserve: (id: ThreadId) => Effect.Effect<boolean>;
    readonly isShuttingDown: () => boolean;
    readonly syncQueue: (rt: Runtime) => Effect.Effect<void>;
    readonly start: (rt: Runtime) => Effect.Effect<void>;
    readonly reopen: (rt: Runtime) => Effect.Effect<void>;
  },
) =>
  Effect.gen(function* () {
    if (Option.isSome(ended)) yield* Fiber.await(ended.value);
    const returned = yield* wait;
    if (returned === undefined) return;
    const shouldReopen = yield* locked(
      rt,
      Effect.gen(function* () {
        if (
          deps.isShuttingDown() ||
          rt.closing ||
          rt.reserved ||
          rt.status !== "error" ||
          rt.session !== undefined
        )
          return false;
        const saved = yield* deps.store.getThread(rt.threadId).pipe(Effect.option);
        if (Option.isNone(saved)) return false;
        const { value: thread } = saved;
        const incident = thread.machineIncident;
        if (
          thread.parked ||
          thread.awaitingMachine !== undefined ||
          thread.sentTo !== undefined ||
          thread.sessionSwitch !== undefined ||
          thread.limitWait !== undefined ||
          sessionHostOf(thread) !== returned.hostId ||
          incident?.state !== "lost" ||
          thread.lastError?.at !== expected.at ||
          thread.lastError.turnId !== expected.turnId
        )
          return false;
        if (!(yield* returned.closeOldSession) || !(yield* deps.reserve(rt.threadId))) return false;
        queueContinuation(
          rt,
          MACHINE_LOST_KEY,
          machineLostText(incident.machine, incident.during) +
            computeRecoveryNote(returned.computeIncident),
        );
        yield* deps.syncQueue(rt);
        yield* deps.start(rt);
        return true;
      }),
    );
    if (shouldReopen) yield* deps.reopen(rt);
  });
