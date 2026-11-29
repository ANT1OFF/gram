import type { ThreadId, UserInput, WaitId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { TimersShape } from "../embedding/timers.ts";
import type { EventHubShape } from "../events/event-hub.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { SystemDelivery } from "../runtime/system-delivery.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { DAY_MS } from "../zone-time.ts";

/** The key the news is delivered under: a second request replaces one still waiting. */
export const WAIT_NEWS_KEY = "wait-news";

/**
 * What the thread reads, Gram's own words: the note on Waiting on you that every message carries
 * (`waitNoteText`) follows it and says which item, and whether it was marked done or dismissed.
 */
export const WAIT_NEWS_TEXT =
  "Gram, not the user: the user settled an item of yours on their Waiting on you list.";

/** How long past its time an owed wake is still sent; older news waits for the next message. */
export const WAIT_WAKE_MAX_AGE_MS = DAY_MS;

const HELD_RETRY = Duration.minutes(1);

const owedStillDue = (store: ThreadStoreShape, threadId: ThreadId) =>
  Effect.gen(function* () {
    const owed = yield* store.listWaitWakes(threadId);
    if (owed.length === 0) return { ids: [] as ReadonlyArray<WaitId>, due: false };
    const now = yield* Clock.currentTimeMillis;
    const stale = owed.filter((each) => each.at + WAIT_WAKE_MAX_AGE_MS < now);
    const thread = yield* store.getThread(threadId).pipe(Effect.option);
    const stop = yield* store.wakeStopOf(threadId);
    const stopped = stop !== undefined && (yield* store.lastTurn(threadId))?.id === stop;
    const passed =
      thread._tag === "None"
        ? "gone"
        : thread.value.parked
          ? "archived"
          : thread.value.role === "orchestrator"
            ? "orchestrator"
            : stopped
              ? "stopped"
              : undefined;
    const dropped = passed === undefined ? stale : owed;
    if (dropped.length > 0) {
      yield* store.clearWaitWakes(
        threadId,
        dropped.map((each) => each.id),
      );
      yield* Effect.logInfo("Waiting on you news left for the next message").pipe(
        Effect.annotateLogs({ threadId, items: dropped.length, why: passed ?? "stale" }),
      );
    }
    const left = owed.filter((each) => !dropped.includes(each));
    return { ids: left.map((each) => each.id), due: left.every((each) => each.at <= now) };
  });

/**
 * Tells a thread of the user's Done or Dismiss on an item it raised, rather than leave the news for
 * whatever message comes next: once the tray's Undo has lapsed (`ThreadStore.listWaitWakes`), one
 * system delivery under `WAIT_NEWS_KEY`, which waits behind a running turn, a card, a limit wait or
 * a queue hold, and carries the items' news as its note. Whether it goes is decided when the thread
 * can take it: by then an Undo, a message that carried the news first, `list_waits`, an archive, a
 * stop of the thread's turn (`ThreadStore.wakeStopOf`) or `WAIT_WAKE_MAX_AGE_MS` may have ended
 * what it owed, and then nothing is sent. An orchestrator is never woken: its digest tells it.
 * What is owed is stored, so a restart arms it again.
 */
export const makeWaitWakes = ({
  store,
  runtimes,
  hub,
  timers,
}: {
  readonly store: ThreadStoreShape;
  readonly runtimes: Pick<ThreadRuntimesShape, "requestSystemDelivery" | "queueHoldsFor">;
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

    const retry = (threadId: ThreadId) =>
      FiberMap.run(
        alarms,
        threadId,
        Effect.sleep(HELD_RETRY).pipe(Effect.andThen(FiberSet.run(telling, tell(threadId)))),
      ).pipe(Effect.asVoid);

    const delivery = (threadId: ThreadId): SystemDelivery => ({
      steer: true,
      build: () =>
        Effect.gen(function* () {
          const { ids, due } = yield* owedStillDue(store, threadId);
          if (ids.length === 0) return undefined;
          if (!due) {
            yield* arm(threadId);
            return undefined;
          }
          if (yield* runtimes.queueHoldsFor(threadId)) {
            yield* retry(threadId);
            return undefined;
          }
          return { text: WAIT_NEWS_TEXT } satisfies UserInput;
        }),
      accepted: () => Effect.void,
      failed: (_turnId, reason) =>
        Effect.logWarning("Waiting on you news not delivered; kept for later").pipe(
          Effect.annotateLogs({ threadId, reason }),
          Effect.andThen(retry(threadId)),
        ),
    });

    const tell = (threadId: ThreadId): Effect.Effect<void> =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const { ids, due } = yield* owedStillDue(store, threadId);
          if (ids.length === 0) return;
          if (!due) return yield* arm(threadId);
          if (yield* runtimes.queueHoldsFor(threadId)) return yield* retry(threadId);
          yield* runtimes
            .requestSystemDelivery(threadId, WAIT_NEWS_KEY, delivery(threadId))
            .pipe(Effect.catchTag("ThreadNotFound", () => Effect.void));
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
