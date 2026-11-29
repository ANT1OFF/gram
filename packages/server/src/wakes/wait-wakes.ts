import type { ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { TimersShape } from "../embedding/timers.ts";
import type { EventHubShape } from "../events/event-hub.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";

/** The key the news is sent under: a second wake replaces one still queued, after a restart too. */
export const WAIT_NEWS_KEY = "wait-news";

/**
 * What the thread reads, Gram's own words: the note on Waiting on you that every message carries
 * (`waitNoteText`) follows it and says which item, and whether it was marked done or dismissed.
 */
export const WAIT_NEWS_TEXT =
  "Gram, not the user: the user settled an item of yours on their Waiting on you list.";

/**
 * Tells a thread of the user's Done or Dismiss on an item it raised, rather than leave the news for
 * whatever message comes next: once the tray's Undo has lapsed (`ThreadStore.listWaitWakes`), one
 * notice, under `WAIT_NEWS_KEY`, which goes through the same holds as every notice (a paused
 * workspace, a limit wait, a card) and carries the items' news as its note. An Undo inside the
 * window, a message that carries the news first, an archived thread, an orchestrator (its digest
 * tells it) or a thread someone stopped owes nothing more. What a send couldn't deliver stays owed
 * for the next change to the thread's items or the next start.
 */
export const makeWaitWakes = ({
  store,
  runtimes,
  hub,
  timers,
}: {
  readonly store: ThreadStoreShape;
  readonly runtimes: Pick<ThreadRuntimesShape, "sendNotice" | "stoppedBy">;
  readonly hub: Pick<EventHubShape, "internalEvents">;
  readonly timers: TimersShape;
}) =>
  Effect.gen(function* () {
    const alarms = yield* FiberMap.make<ThreadId>();
    const telling = yield* FiberSet.make<void>();
    const lock = yield* Semaphore.make(1);
    let started = false;

    const arm = (threadId: ThreadId): Effect.Effect<void> =>
      Effect.gen(function* () {
        const owed = yield* store.listWaitWakes(threadId);
        if (owed.length === 0) return yield* FiberMap.remove(alarms, threadId);
        const at = Math.max(...owed.map((each) => each.at));
        yield* FiberMap.run(
          alarms,
          threadId,
          timers
            .until(`wait-news:${threadId}`, at)
            .pipe(Effect.andThen(FiberSet.run(telling, tell(threadId)))),
        );
      });

    const tell = (threadId: ThreadId): Effect.Effect<void> =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const owed = yield* store.listWaitWakes(threadId);
          if (owed.length === 0) return;
          const now = yield* Clock.currentTimeMillis;
          if (owed.some((each) => each.at > now)) return yield* arm(threadId);
          const ids = owed.map((each) => each.id);
          const thread = yield* store.getThread(threadId).pipe(Effect.option);
          const stopped = yield* runtimes.stoppedBy(threadId);
          const passed =
            thread._tag === "None"
              ? "gone"
              : thread.value.parked
                ? "archived"
                : thread.value.role === "orchestrator"
                  ? "orchestrator"
                  : stopped !== undefined && stopped.kind !== "gram"
                    ? "stopped"
                    : undefined;
          if (passed !== undefined) {
            yield* store.clearWaitWakes(threadId, ids);
            return yield* Effect.logInfo("Waiting on you news left for the next message").pipe(
              Effect.annotateLogs({ threadId, items: ids.length, why: passed }),
            );
          }
          const sent = yield* runtimes
            .sendNotice(threadId, WAIT_NEWS_KEY, { text: WAIT_NEWS_TEXT })
            .pipe(
              Effect.as(true),
              Effect.catch((e) =>
                Effect.logWarning("Waiting on you news not sent; kept for later").pipe(
                  Effect.annotateLogs({ threadId, error: e.message }),
                  Effect.as(false),
                ),
              ),
            );
          if (sent) yield* store.clearWaitWakes(threadId, ids);
        }),
      );

    yield* hub
      .internalEvents(
        (event): event is Extract<typeof event, { type: "thread.waits" }> =>
          event.type === "thread.waits",
        "wait wakes",
      )
      .pipe(
        Stream.runForEach(({ threadId }) => (started ? arm(threadId) : Effect.void)),
        Effect.forkScoped,
      );

    return {
      /** Arms what every thread is owed, one already due at once; the next changes arm their own. */
      start: Effect.gen(function* () {
        if (started) return;
        started = true;
        const owed = yield* store.listWaitWakes();
        for (const threadId of new Set(owed.map((each) => each.threadId))) yield* arm(threadId);
      }),
    };
  });
