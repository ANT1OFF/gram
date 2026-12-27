import { type ThreadId, type WaitId, type WaitItem, waitIsKept } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { AnswerNote } from "./event-sink.ts";
import type { OpenAsk } from "./open-asks.ts";
import { parseWaitAskId, waitAsk, waitAskId, waitResolution, waitShown } from "./wait-asks.ts";

/** Threads' Waiting on you as the sink reads it (`EventSinkOptions.waits`). */
export interface SinkWaits {
  /** Every thread's open items, for `sink.started`. */
  readonly open: Effect.Effect<
    ReadonlyArray<{ readonly threadId: ThreadId; readonly items: ReadonlyArray<WaitItem> }>
  >;
  /** One item as stored, resolved or deleted; `undefined` when there is none. */
  readonly get: (threadId: ThreadId, id: WaitId) => Effect.Effect<WaitItem | undefined>;
}

/** The store's Waiting on you, as the sink reads it. */
export const storeWaits = (
  store: Pick<ThreadStoreShape, "listThreads" | "listWaits" | "getWait">,
): SinkWaits => ({
  open: Effect.gen(function* () {
    const threads = yield* store.listThreads;
    return yield* Effect.forEach(
      threads,
      (thread) =>
        store.listWaits(thread.id).pipe(Effect.map((items) => ({ threadId: thread.id, items }))),
      { concurrency: 8 },
    );
  }),
  get: (threadId, id) =>
    store.getWait(threadId, id).pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined))),
});

/** One `wt:` ask event, for the sink to scope to its thread's workspace and record. */
export interface WaitAskRecord {
  readonly type: "ask.opened" | "ask.resolved";
  readonly threadId: ThreadId;
  readonly actor?: { readonly kind: "person"; readonly id: string };
  readonly data: Record<string, unknown>;
}

/** The `wt:` asks the sink holds open, one per open item, and the events that move them. */
export interface WaitAsks {
  /**
   * Forgets what it held and reads every thread's open items afresh, for a new source: the
   * entries its `sink.started` lists in `openAsks`, each with its key, and their `ask.opened`s. An
   * item that can't be read lists nothing.
   */
  readonly opening: Effect.Effect<{
    readonly listed: ReadonlyArray<OpenAsk>;
    readonly events: ReadonlyArray<WaitAskRecord>;
  }>;
  /**
   * A thread's open items, in full, as `thread.waits` carries them: an item new or edited since
   * opens its ask again under its new key, and one no longer open resolves its ask, saying how it
   * ended as stored.
   */
  readonly changed: (
    threadId: ThreadId,
    open: ReadonlyArray<WaitItem>,
  ) => Effect.Effect<ReadonlyArray<WaitAskRecord>>;
  /** A removed thread's items wait on nobody now: their asks are withdrawn. */
  readonly removed: (threadId: ThreadId) => ReadonlyArray<WaitAskRecord>;
}

const opened = (threadId: ThreadId, item: WaitItem, undoneBy?: string): WaitAskRecord => ({
  type: "ask.opened",
  threadId,
  data: waitAsk(threadId, item, undoneBy),
});

/**
 * Tracks the open items `reader` reads, or none without one. `takeAnswer` hands over, once, a
 * person's Done noted for an ask (`EventSinkShape.noteAnswer`), or their Undo for the ask it opens.
 */
export const makeWaitAsks = (
  reader: SinkWaits | undefined,
  takeAnswer: (askId: string) => AnswerNote | undefined,
): WaitAsks => {
  const open = new Map<string, { readonly threadId: ThreadId; readonly shown: string }>();
  return {
    opening: Effect.gen(function* () {
      open.clear();
      if (reader === undefined) return { listed: [], events: [] };
      const events: Array<WaitAskRecord> = [];
      for (const { threadId, items } of yield* reader.open) {
        for (const item of items) {
          if (!waitIsKept(item)) continue;
          open.set(waitAskId(threadId, item), { threadId, shown: waitShown(item) });
          events.push(opened(threadId, item));
        }
      }
      return { listed: [...open].map(([id, { shown }]) => ({ id, shown })), events };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("event sink: waiting items could not be read", cause).pipe(
          Effect.as({ listed: [], events: [] }),
        ),
      ),
    ),
    changed: (threadId, items) =>
      Effect.gen(function* () {
        if (reader === undefined) return [];
        const events: Array<WaitAskRecord> = [];
        const now = new Set<string>();
        for (const item of items) {
          if (!waitIsKept(item)) continue;
          const id = waitAskId(threadId, item);
          now.add(id);
          const shown = waitShown(item);
          if (open.get(id)?.shown === shown) continue;
          const undoneBy = open.has(id) ? undefined : takeAnswer(id)?.answeredBy;
          open.set(id, { threadId, shown });
          events.push(opened(threadId, item, undoneBy));
        }
        for (const [id, where] of open) {
          if (where.threadId !== threadId || now.has(id)) continue;
          open.delete(id);
          const waitId = parseWaitAskId(id)?.waitId;
          const item =
            waitId === undefined
              ? undefined
              : yield* reader
                  .get(threadId, waitId)
                  .pipe(Effect.catchCause(() => Effect.succeed(undefined)));
          const data = waitResolution(id, item, takeAnswer(id));
          const by = typeof data["answeredBy"] === "string" ? data["answeredBy"] : undefined;
          events.push({
            type: "ask.resolved",
            threadId,
            ...(by === undefined ? {} : { actor: { kind: "person", id: by } }),
            data,
          });
        }
        return events;
      }),
    removed: (threadId) => {
      const events: Array<WaitAskRecord> = [];
      for (const [id, where] of open) {
        if (where.threadId !== threadId) continue;
        open.delete(id);
        takeAnswer(id);
        events.push({
          type: "ask.resolved",
          threadId,
          data: { id, how: "withdrawn", ending: "withdrawn" },
        });
      }
      return events;
    },
  };
};
