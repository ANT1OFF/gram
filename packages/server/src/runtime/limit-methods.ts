import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { LimitResume } from "./limit-resume.ts";
import { type GetRuntime, locked, type Runtime } from "./runtime-state.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import type { QueueHold, ResumeHold, TurnHold } from "./turn-holds.ts";

/** What the limit and hold `ThreadRuntimes` methods read beside the waits themselves. */
export interface LimitMethodsDeps {
  readonly store: ThreadStoreShape;
  readonly runtimes: ReadonlyMap<ThreadId, Runtime>;
  readonly getRuntime: GetRuntime;
  readonly limitTimers: FiberMap.FiberMap<ThreadId>;
  readonly resumeHolds: Set<ResumeHold>;
  readonly queueHolds: Set<QueueHold>;
  readonly turnHolds: Set<TurnHold>;
  readonly resumeWait: LimitResume["resumeWait"];
  readonly drainQueue: (rt: Runtime) => Effect.Effect<void>;
}

/** The `ThreadRuntimes` methods that resume a limit wait, register a hold or let a held queue go. */
export const makeLimitMethods = ({
  store,
  runtimes,
  getRuntime,
  limitTimers,
  resumeHolds,
  queueHolds,
  turnHolds,
  resumeWait,
  drainQueue,
}: LimitMethodsDeps): Pick<
  ThreadRuntimesShape,
  "resumeLimitWait" | "holdResumes" | "holdQueues" | "holdAgentTurns" | "releaseQueue"
> => ({
  resumeLimitWait: (threadId) =>
    Effect.gen(function* () {
      yield* FiberMap.remove(limitTimers, threadId);
      yield* resumeWait(threadId, true);
    }),
  holdResumes: (hold) =>
    Effect.acquireRelease(
      Effect.sync(() => void resumeHolds.add(hold)),
      () => Effect.sync(() => void resumeHolds.delete(hold)),
    ),
  holdQueues: (hold) =>
    Effect.acquireRelease(
      Effect.sync(() => void queueHolds.add(hold)),
      () => Effect.sync(() => void queueHolds.delete(hold)),
    ),
  holdAgentTurns: (hold) =>
    Effect.acquireRelease(
      Effect.sync(() => void turnHolds.add(hold)),
      () => Effect.sync(() => void turnHolds.delete(hold)),
    ),
  releaseQueue: (threadId) =>
    Effect.gen(function* () {
      const rt =
        runtimes.get(threadId) ??
        ((yield* store.listQueue(threadId)).length > 0 ? yield* getRuntime(threadId) : undefined);
      if (rt === undefined) return;
      yield* locked(rt, drainQueue(rt));
    }).pipe(Effect.ignore),
});
