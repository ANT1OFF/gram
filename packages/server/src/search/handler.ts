import * as Effect from "effect/Effect";
import { hiddenThreads } from "../embedding/readable-by.ts";
import { ServerRecords } from "../persistence/server-records.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { Handlers } from "../rpc/handlers/common.ts";

/** `thread.search`. */
export const searchHandlers = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const { search } = yield* ServerRecords;

  return {
    "thread.search": ({ query, threadId, limit }) =>
      Effect.gen(function* () {
        if (threadId !== undefined) yield* store.getThread(threadId);
        const hidden = yield* hiddenThreads;
        return yield* search.threads({ query, threadId, limit, hidden });
      }),
  } satisfies Partial<Handlers>;
});
