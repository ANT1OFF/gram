import {
  PROMPT_HISTORY_LIMIT,
  PROMPT_HISTORY_THREADS,
  promptsFromMessages,
  promptText,
  type GramUIMessage,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { readableOnly } from "../../embedding/readable-by.ts";
import {
  findUserMessages,
  ThreadStore,
  type ThreadStoreShape,
} from "../../persistence/thread-store.ts";
import type { Handlers } from "./common.ts";

/** ↑/↓ prompt recall from the thread's and project's stored user messages. */
export const readPromptHistory = (store: ThreadStoreShape, threadId: ThreadId, limit?: number) =>
  Effect.gen(function* () {
    const thread = yield* store.getThread(threadId);
    const others = (yield* readableOnly(yield* store.listThreads, (other) => other))
      .filter((other) => other.id !== threadId && other.projectId === thread.projectId)
      .toSorted((a, b) => b.lastActivityAt - a.lastActivityAt)
      .slice(0, PROMPT_HISTORY_THREADS);
    const cap = Math.max(0, Math.min(limit ?? PROMPT_HISTORY_LIMIT, PROMPT_HISTORY_LIMIT));
    const seen = new Set<string>();
    const transcripts: Array<ReadonlyArray<GramUIMessage>> = [];
    for (const t of [thread, ...others]) {
      if (seen.size >= Math.max(1, cap)) break;
      transcripts.push(
        yield* findUserMessages(store, t.id, {
          from: "newest",
          count: Math.max(1, cap) - seen.size,
          keep: (message) => {
            const text = promptText(message);
            if (text === "" || seen.has(text)) return false;
            seen.add(text);
            return true;
          },
        }),
      );
    }
    return promptsFromMessages(transcripts, cap);
  });

/** `thread.promptHistory`: ↑/↓ recall from the user messages already stored, never a copy. */
export const promptHistoryHandlers = Effect.gen(function* () {
  const store = yield* ThreadStore;

  return {
    "thread.promptHistory": ({ threadId, limit }) =>
      readPromptHistory(store, threadId, limit).pipe(Effect.map((prompts) => ({ prompts }))),
  } satisfies Partial<Handlers>;
});
