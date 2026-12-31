import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import type { MessageDelta } from "../persistence/message-progress.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { type InFlight, type Runtime, SAVE_WITHIN } from "./runtime-state.ts";

/**
 * How stale a streaming message's search index row may get. Each refresh indexes the whole message
 * again, so it waits as long as the message is old, within these bounds.
 */
export const SEARCH_REFRESH_MS = 5_000;
const SEARCH_REFRESH_MOST_MS = 60_000;

/** The waits between a timed refresh's tries while another connection holds the write lock. */
export const SEARCH_REFRESH_RETRY_MS = [100, 200, 400, 800, 1_600, 3_200] as const;

const monotonicMs = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n));

const holdsSome = ({ parts, metadata, toolTimes }: MessageDelta): boolean =>
  parts.length > 0 || Object.keys(metadata).length > 0 || Object.keys(toolTimes).length > 0;

interface MessageSavesDeps {
  readonly store: ThreadStoreShape;
  readonly refreshes: FiberMap.FiberMap<string>;
  readonly settled: (rt: Runtime, messageId: string) => Effect.Effect<void>;
  readonly flushUnsaved: (rt: Runtime) => Effect.Effect<void>;
}

/**
 * How a streaming message reaches the store. `persist` opens it with its first part, adds only
 * what is new after that, and settles it once it is whole; `persistSoon` lets the parts that end
 * within `SAVE_WITHIN` go together. The caller holds the thread's feed lock.
 */
export const makeMessageSaves = ({ store, refreshes, settled, flushUnsaved }: MessageSavesDeps) => {
  const searchIndexed = new WeakMap<InFlight, { readonly first: number; readonly last: number }>();

  const refreshDue = (inFlight: InFlight, now: number) => {
    const { first, last } = searchIndexed.get(inFlight) ?? { first: now, last: now };
    return last + Math.min(SEARCH_REFRESH_MOST_MS, Math.max(SEARCH_REFRESH_MS, last - first));
  };

  const noteIndexed = Effect.fnUntraced(function* (inFlight: InFlight) {
    const last = yield* monotonicMs;
    searchIndexed.set(inFlight, { first: searchIndexed.get(inFlight)?.first ?? last, last });
  });

  const refreshLater = (rt: Runtime, inFlight: InFlight, at: number) =>
    Effect.gen(function* () {
      const delayMs = Math.max(0, at - (yield* monotonicMs));
      for (const waitMs of [delayMs, ...SEARCH_REFRESH_RETRY_MS]) {
        yield* Effect.sleep(waitMs);
        if (yield* store.refreshSearch(rt.threadId, inFlight.messageId)) {
          yield* noteIndexed(inFlight);
          return;
        }
      }
      yield* Effect.logWarning("search: the write lock stayed held; a streaming message waits");
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("search: couldn't refresh a streaming message").pipe(
          Effect.annotateLogs({ threadId: rt.threadId, cause: String(cause) }),
        ),
      ),
    );

  const persist = (rt: Runtime, inFlight: InFlight, turnOver = false) =>
    Effect.gen(function* () {
      const { accumulator, messageId, turnId } = inFlight;
      const { threadId } = rt;
      const whole = inFlight.finished && accumulator.preliminaryTools().length === 0;
      const tells = whole || (turnOver && inFlight.finished);
      const key = `${threadId} ${messageId}`;
      const delta = accumulator.delta();
      const nothingNew = delta !== undefined && !holdsSome(delta);
      inFlight.unsaved = false;
      if (nothingNew && (inFlight.settled || (inFlight.keptOpen && !tells))) return inFlight.rev;
      if (tells) {
        yield* FiberMap.remove(refreshes, key);
        const rev =
          inFlight.keptOpen && delta !== undefined
            ? yield* store.settleMessage(threadId, messageId, delta)
            : undefined;
        inFlight.rev =
          rev ?? (yield* store.upsertMessage(threadId, accumulator.snapshot(), turnId));
        accumulator.saved();
        inFlight.keptOpen = false;
        inFlight.settled = true;
        yield* settled(rt, messageId);
        return inFlight.rev;
      }
      inFlight.settled = false;
      const added =
        inFlight.keptOpen &&
        delta !== undefined &&
        (yield* store.appendToMessage(threadId, messageId, delta));
      if (!added) {
        inFlight.rev = yield* store.openMessage(threadId, accumulator.snapshot(), turnId);
        inFlight.keptOpen = true;
        yield* noteIndexed(inFlight);
      }
      accumulator.saved();
      if (added) {
        const at = refreshDue(inFlight, yield* monotonicMs);
        yield* FiberMap.run(refreshes, key, refreshLater(rt, inFlight, at), {
          onlyIfMissing: true,
        });
      }
      return inFlight.rev;
    });

  const persistSoon = (rt: Runtime, inFlight: InFlight) => {
    inFlight.unsaved = true;
    return FiberMap.run(
      refreshes,
      `save ${rt.threadId} ${inFlight.messageId}`,
      Effect.sleep(SAVE_WITHIN).pipe(Effect.andThen(flushUnsaved(rt))),
      { onlyIfMissing: true },
    );
  };

  return { persist, persistSoon };
};
