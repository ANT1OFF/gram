import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { lastTypedBy, wroteInTurnAt } from "./turn-input.ts";

type Store = Pick<
  ThreadStoreShape,
  "firstMessages" | "getThread" | "turnMessages" | "userMessagePage"
>;

const ledBy = (store: Store, worker: Thread, orchestrator: ThreadId) =>
  Effect.gen(function* () {
    const [brief] = yield* store.firstMessages(worker.id, 1);
    if (brief?.metadata?.ownWords?.some(({ of }) => of === orchestrator) !== true) return undefined;
    const leader = yield* store.getThread(orchestrator);
    return leader.startedBy ?? (yield* lastTypedBy(store, orchestrator, worker.createdAt));
  });

/**
 * Whom a worker of `orchestrator` works for: who started it, or who had typed there last. Nobody,
 * where anyone else typed or answered in the turn that started it, or where that can't be told.
 */
export const workedFor = (store: Store, worker: Thread, orchestrator: ThreadId) =>
  Effect.gen(function* () {
    const person = worker.startedBy ?? (yield* ledBy(store, worker, orchestrator));
    const wrote = yield* wroteInTurnAt(store, orchestrator, worker.createdAt);
    return wrote.every((each) => each === person) ? person : undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));
