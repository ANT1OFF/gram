import { parseQuestions, QUESTIONS_FILE, ThreadId } from "@gram/contracts";
import { storedQuestionList } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import type { OrchestrationMemoryShape } from "../orchestration/memory.ts";
import { readOutbox as readStoredOutbox } from "../orchestration/outbox.ts";
import { publicQuestion, questionsOf } from "../orchestration/worker-questions.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { EventSinkOptions, SinkOrchestrator } from "./event-sink.ts";
import { openAsksOf } from "./open-asks.ts";
import { storeWaits } from "./wait-ask-tracker.ts";

/**
 * What a sink reads of the server's own store for the asks it opens with and keeps: the open
 * cards, queues, Waiting on you, worker questions and orchestrators' questions.
 */
export const storeSinkReaders = (
  store: ThreadStoreShape,
  memory: Pick<OrchestrationMemoryShape, "read">,
): Required<
  Pick<
    EventSinkOptions,
    "openAsks" | "keptAsks" | "queued" | "waits" | "workerQuestions" | "orchestrators"
  >
> => ({
  openAsks: openAsksOf(store),
  keptAsks: openAsksOf(store, true),
  queued: Effect.gen(function* () {
    const holding = [...(yield* store.summaryItems)].filter(([, items]) => Boolean(items.queued));
    const counts = yield* Effect.forEach(
      holding,
      ([id]) =>
        store
          .listQueue(ThreadId.make(id))
          .pipe(
            Effect.map(
              (items) => [id, items.filter((i) => i.turnId === undefined).length] as const,
            ),
          ),
      { concurrency: 4 },
    );
    return new Map(counts.filter(([, count]) => count > 0));
  }),
  waits: storeWaits(store),
  workerQuestions: (workspaceId) =>
    Effect.gen(function* () {
      const ids =
        workspaceId === undefined
          ? (yield* store.listWorkspaces).map((state) => state.workspace.id)
          : [workspaceId];
      const lists = yield* Effect.forEach(
        ids,
        (id) =>
          store
            .getOutbox(id)
            .pipe(
              Effect.map((row) => questionsOf(readStoredOutbox(row).state).map(publicQuestion)),
            ),
        { concurrency: 4 },
      );
      return lists.flat();
    }),
  orchestrators: (workspaceId) =>
    Effect.gen(function* () {
      const states =
        workspaceId === undefined
          ? yield* store.listWorkspaces
          : yield* store.getWorkspace(workspaceId).pipe(
              Effect.map((state) => [state]),
              Effect.catchTag("NotFound", () => Effect.succeed([])),
            );
      const found = yield* Effect.forEach(
        states,
        (state) =>
          Effect.gen(function* () {
            const threadId = state.workspace.orchestratorThreadId;
            if (threadId === undefined) {
              const none: SinkOrchestrator[] = [{ workspaceId: state.workspace.id, questions: [] }];
              return none;
            }
            const thread = yield* store.getThread(threadId);
            const kept = readStoredOutbox(yield* store.getOutbox(state.workspace.id)).state
              .memoryQuestions;
            const content =
              kept !== undefined
                ? undefined
                : yield* memory
                    .read(state.workspace.id, QUESTIONS_FILE)
                    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined)));
            const one: SinkOrchestrator[] = [
              {
                workspaceId: state.workspace.id,
                thread,
                paused: state.paused,
                questions:
                  kept !== undefined
                    ? storedQuestionList(kept)
                    : content === undefined
                      ? []
                      : parseQuestions(content),
              },
            ];
            return one;
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logError("event sink: an orchestrator could not be read", cause).pipe(
                Effect.as([
                  { workspaceId: state.workspace.id, questions: [], unread: true },
                ] as SinkOrchestrator[]),
              ),
            ),
          ),
        { concurrency: 4 },
      );
      return found.flat();
    }),
});
