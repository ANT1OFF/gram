import type { AskedBy, Thread, ThreadId, UserInput } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { ownWordsNow, type WordsSource, wordsSent } from "../persistence/words-sources.ts";
import type { BriefWords } from "./outbox.ts";
import type { OrchestrationShape } from "./service/shape.ts";
import { attachUserWords, withBriefFooters } from "./user-words.ts";

/** Whose words a brief holds that `caller`'s agent wrote just now, and Gram put those of `copied` in. */
export const briefWordsNow = (
  store: Pick<ThreadStoreShape, "threadWords">,
  caller: ThreadId,
  copied: ReadonlyArray<WordsSource> = [],
): Effect.Effect<BriefWords> =>
  Effect.map(ownWordsNow(store, caller), ({ ownWords: [own] }) => ({ own, copied }));

/** The brief `caller`'s agent wrote, with the workspace's footers and its user's latest messages. */
export const writtenBrief = (
  store: Pick<ThreadStoreShape, "threadWords"> & Parameters<typeof attachUserWords>[0],
  caller: ThreadId,
  text: string,
  { writers, ...footers }: Effect.Success<ReturnType<OrchestrationShape["briefFooter"]>>,
  userMessages: number | undefined,
) =>
  Effect.gen(function* () {
    const whole = withBriefFooters(text, footers);
    const given = yield* attachUserWords(store, "spawn_worker", caller, whole, userMessages);
    const copied = [...writers, ...given.copied];
    return { brief: given.text, briefWords: yield* briefWordsNow(store, caller, copied) };
  });

/**
 * A worker's brief as its orchestrator's message. One an event routine wrote also quotes what the
 * event says, which is whoever's on GitHub. `writers` are those of the workspace's texts it holds: its
 * footers, and the routine that wrote it. `words` says what the orchestrator's own agent wrote of it,
 * and whose words Gram put in then; without it all of it counts as whoever's words that thread holds.
 */
export const briefInput = (
  {
    brief,
    routine,
  }: { readonly brief: string; readonly routine?: { readonly event?: string } | undefined },
  caller: Pick<Thread, "id" | "title">,
  askedBy: AskedBy | undefined,
  writers: ReadonlyArray<WordsSource>,
  words?: BriefWords,
): UserInput => {
  const copied = [...writers, ...(words?.copied ?? [])];
  return {
    text: brief,
    origin: {
      threadId: caller.id,
      title: caller.title,
      depth: 1,
      role: "orchestrator",
      ...(askedBy === undefined ? {} : { askedBy }),
    },
    ...wordsSent(caller.id, copied, words?.own),
    ...(routine?.event === undefined ? {} : { quotesOthers: true, fromOutside: true }),
  };
};
