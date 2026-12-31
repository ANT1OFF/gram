import { type GramUIMessage, type ThreadId, wordsOf } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { basename } from "node:path";
import { TEXTS_START, type TextCursor } from "../persistence/message-texts.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { mentionForms, pathsWrittenIn, writesOneOf } from "./files.ts";

const PAGE = 50;

const THREADS_KEPT = 8;

const SLICE_MS = 8;

interface ThreadPaths {
  readonly lock: Semaphore.Semaphore;
  feedRev: number;
  resetRev: number;
  cursor: TextCursor;
  readonly byMessage: Map<string, ReadonlySet<string>>;
  readonly counts: Map<string, number>;
}

const replace = (paths: ThreadPaths, id: string, next: ReadonlySet<string>) => {
  for (const path of paths.byMessage.get(id) ?? []) {
    const left = (paths.counts.get(path) ?? 0) - 1;
    if (left > 0) paths.counts.set(path, left);
    else paths.counts.delete(path);
  }
  if (next.size === 0) paths.byMessage.delete(id);
  else paths.byMessage.set(id, next);
  for (const path of next) paths.counts.set(path, (paths.counts.get(path) ?? 0) + 1);
};

const forget = (paths: ThreadPaths) => {
  paths.feedRev = -1;
  paths.cursor = TEXTS_START;
  paths.byMessage.clear();
  paths.counts.clear();
};

const liveWrites = (messages: ReadonlyArray<GramUIMessage>, path: string): boolean => {
  const name = basename(path.trim());
  return messages.some(({ parts }) =>
    parts.some((part) => {
      const words = wordsOf(part);
      if (words === undefined || !(words.includes(name) || words.includes("%"))) return false;
      return writesOneOf(new Set(pathsWrittenIn(words)), mentionForms(path));
    }),
  );
};

/**
 * Answers whether a thread's messages write a path (`writesOneOf` over their texts), from
 * the paths they hold rather than from the messages: a transcript asks about up to
 * `FS_RESOLVE_LIMIT` paths at once and again at each turn, and reading a long thread for each
 * stopped the event loop for seconds. The first question reads the thread, in slices that let other
 * work run; a later one reads only the messages changed since. A message rewritten or deleted
 * stops vouching for what it no longer writes. `live` gives the messages still being written, which
 * grow without a feed revision.
 */
export const makeWrittenPaths = (
  store: Pick<ThreadStoreShape, "feedRevision" | "messageTextsAfter">,
  live: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<GramUIMessage>>,
) => {
  const threads = new Map<ThreadId, ThreadPaths>();

  const pathsOf = (threadId: ThreadId): ThreadPaths => {
    const paths = threads.get(threadId) ?? {
      lock: Semaphore.makeUnsafe(1),
      feedRev: -1,
      resetRev: -1,
      cursor: TEXTS_START,
      byMessage: new Map(),
      counts: new Map(),
    };
    threads.delete(threadId);
    threads.set(threadId, paths);
    if (threads.size > THREADS_KEPT) threads.delete(threads.keys().next().value!);
    return paths;
  };

  const catchUp = (threadId: ThreadId, paths: ThreadPaths) =>
    Effect.gen(function* () {
      const feed = yield* store.feedRevision(threadId);
      if (feed === undefined) return forget(paths);
      if (feed.resetRev !== paths.resetRev) {
        forget(paths);
        paths.resetRev = feed.resetRev;
      }
      if (feed.rev === paths.feedRev) return;
      let sliceStart = performance.now();
      for (;;) {
        const page = yield* store.messageTextsAfter(threadId, paths.cursor, PAGE);
        for (const message of page) {
          const written = new Set<string>();
          for (const text of message.texts) {
            for (const path of pathsWrittenIn(text)) written.add(path);
            if (performance.now() - sliceStart < SLICE_MS) continue;
            yield* Effect.yieldNow;
            sliceStart = performance.now();
          }
          replace(paths, message.id, written);
          paths.cursor = { rev: message.rev, seq: message.seq };
        }
        if (page.length < PAGE) break;
      }
      paths.feedRev = feed.rev;
    });

  return (threadId: ThreadId, path: string): Effect.Effect<boolean> =>
    Effect.suspend(() => {
      const paths = pathsOf(threadId);
      return paths.lock
        .withPermits(1)(
          Effect.map(catchUp(threadId, paths), () => writesOneOf(paths.counts, mentionForms(path))),
        )
        .pipe(
          Effect.flatMap((stored) =>
            stored
              ? Effect.succeed(true)
              : Effect.map(live(threadId), (messages) => liveWrites(messages, path)),
          ),
        );
    });
};
