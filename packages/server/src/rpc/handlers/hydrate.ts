import * as Effect from "effect/Effect";
import { ThreadAssist } from "../../helper/assist.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import type { Handlers } from "./common.ts";
import { readPromptHistory } from "./prompt-history.ts";

/**
 * `thread.hydrate`: per-thread metadata read in one round trip on navigation (browser status,
 * stashed drafts, prompt history, and optionally recap and reply suggestions).
 */
export const hydrateHandlers = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const assist = yield* ThreadAssist;

  return {
    "thread.hydrate": ({ threadId, includeRecap, includeSuggestions }) =>
      Effect.gen(function* () {
        yield* store.getThread(threadId);
        const readBrowserStatus = Effect.gen(function* () {
          const status = yield* runtimes.browserStatusOf(threadId);
          if (status.state !== "on") return status;
          const notReady = yield* runtimes.browserNotReadyOf(threadId);
          return notReady === undefined ? status : { ...status, notReady };
        });
        const [browserStatus, stashes, promptHistory, recap, suggestions] = yield* Effect.all(
          [
            readBrowserStatus,
            store.listStashes(threadId),
            readPromptHistory(store, threadId),
            includeRecap === true
              ? assist.recap(threadId).pipe(Effect.map((view) => view ?? null))
              : Effect.succeed(undefined),
            includeSuggestions === true
              ? assist.suggestions(threadId).pipe(Effect.map((s) => s ?? null))
              : Effect.succeed(undefined),
          ],
          { concurrency: "unbounded" },
        );
        return {
          browserStatus,
          stashes: [...stashes],
          promptHistory: [...promptHistory],
          ...(recap === undefined ? {} : { recap }),
          ...(suggestions === undefined ? {} : { suggestions }),
        };
      }),
  } satisfies Partial<Handlers>;
});
