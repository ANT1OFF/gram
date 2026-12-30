import {
  isSpendCap,
  THREAD_ERROR_TEXT_MAX,
  type ThreadError,
  type ThreadId,
  type TurnId,
  type UserInput,
  type WaitId,
} from "@gram/contracts";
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
import type { SystemDelivery, SystemDeliveryFailure } from "../runtime/system-delivery.ts";
import { excerpt } from "../runtime/thread-error.ts";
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

/**
 * How long after each failed try the news is tried again. Every try opens the thread's session and
 * changes its status, which a hosted platform reads as the server being in use, so one that keeps
 * failing (a folder that can't be put back) ends after the last of these: the news then waits for
 * the thread's next message, and the user is told.
 */
export const WAIT_WAKE_RETRIES: ReadonlyArray<Duration.Duration> = [
  Duration.minutes(1),
  Duration.minutes(2),
  Duration.minutes(5),
  Duration.minutes(10),
];

const COUNT_LAPSES_MS = Duration.toMillis(Duration.hours(1));

/** What a thread that couldn't be told says after its own error. */
export const WAIT_WAKE_GAVE_UP = `Gram tried ${WAIT_WAKE_RETRIES.length + 1} times, then stopped. Send a message to try again.`;

const withGaveUp = (error: ThreadError): ThreadError =>
  error.text.includes(WAIT_WAKE_GAVE_UP)
    ? error
    : {
        ...error,
        text: `${excerpt(error.text, THREAD_ERROR_TEXT_MAX - WAIT_WAKE_GAVE_UP.length - 1)} ${WAIT_WAKE_GAVE_UP}`,
      };

const refusedAtCap = (error: ThreadError | undefined, turnId: TurnId | undefined): boolean =>
  error !== undefined && isSpendCap(error) && turnId !== undefined && error.turnId === turnId;

interface Failing {
  readonly ids: ReadonlySet<WaitId>;
  readonly tries: number;
  readonly notBefore: number;
}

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
 * What is owed is stored, so a restart arms it again. A delivery that fails is tried again after each
 * of `WAIT_WAKE_RETRIES`, then given up; the tries are counted anew for an item settled since, and
 * after a restart, when a machine may still be on its way back. One whose own turn was refused over a spend cap
 * (`isSpendCap`) isn't tried again: only a person raises it, and the news then goes with the next
 * message. The wait between tries isn't
 * registered with an outside scheduler, so a stopped server isn't started for one.
 */
export const makeWaitWakes = ({
  store,
  runtimes,
  hub,
  timers,
}: {
  readonly store: ThreadStoreShape;
  readonly runtimes: Pick<
    ThreadRuntimesShape,
    "requestSystemDelivery" | "queueHoldsFor" | "updateThread"
  >;
  readonly hub: Pick<EventHubShape, "internalEvents" | "publish">;
  readonly timers: TimersShape;
}) =>
  Effect.gen(function* () {
    const alarms = yield* FiberMap.make<ThreadId>();
    const telling = yield* FiberSet.make<void>();
    const lock = yield* Semaphore.make(1);
    const failing = new Map<ThreadId, Failing>();
    let started = false;

    const arm = (threadId: ThreadId): Effect.Effect<void> =>
      Effect.gen(function* () {
        const owed = yield* store.listWaitWakes(threadId);
        if (owed.length === 0) return yield* FiberMap.remove(alarms, threadId);
        const at = Math.max(...owed.map((each) => each.at));
        const now = yield* Clock.currentTimeMillis;
        const held = failing.get(threadId);
        const wait =
          held !== undefined && owed.every((each) => held.ids.has(each.id))
            ? held.notBefore - now
            : 0;
        yield* FiberMap.run(
          alarms,
          threadId,
          (wait > 0
            ? Effect.sleep(Duration.millis(wait))
            : timers.until(`wait-news:${threadId}`, at)
          ).pipe(Effect.andThen(FiberSet.run(telling, tell(threadId)))),
        );
      });

    const retry = (threadId: ThreadId) =>
      FiberMap.run(
        alarms,
        threadId,
        Effect.sleep(HELD_RETRY).pipe(Effect.andThen(FiberSet.run(telling, tell(threadId)))),
      ).pipe(Effect.asVoid);

    const giveUp = (threadId: ThreadId, tried: ReadonlySet<WaitId>) =>
      Effect.gen(function* () {
        failing.delete(threadId);
        const owed = (yield* owedStillDue(store, threadId)).ids.filter((id) => tried.has(id));
        if (owed.length === 0) return yield* arm(threadId);
        yield* store.clearWaitWakes(threadId, owed);
        const thread = yield* runtimes.updateThread(threadId, (current) =>
          current.lastError === undefined
            ? current
            : { ...current, lastError: withGaveUp(current.lastError) },
        );
        yield* hub.publish({
          type: "notify",
          kind: "error",
          threadId,
          title: `${thread.title}: couldn't be told that you settled an item`,
          body: thread.lastError?.text ?? WAIT_WAKE_GAVE_UP,
        });
        yield* arm(threadId);
      }).pipe(Effect.catchTag("ThreadNotFound", () => Effect.void));

    const failed = (
      threadId: ThreadId,
      tried: ReadonlySet<WaitId>,
      turnId: TurnId | undefined,
      reason: SystemDeliveryFailure,
    ) =>
      Effect.gen(function* () {
        if (reason === "limited") return yield* retry(threadId);
        const thread = yield* store.getThread(threadId).pipe(Effect.option);
        if (thread._tag === "Some" && refusedAtCap(thread.value.lastError, turnId)) {
          failing.delete(threadId);
          yield* store.clearWaitWakes(threadId, [...tried]);
          return yield* arm(threadId);
        }
        const now = yield* Clock.currentTimeMillis;
        const before = failing.get(threadId);
        const again =
          before !== undefined &&
          now < before.notBefore + COUNT_LAPSES_MS &&
          [...tried].every((id) => before.ids.has(id));
        const tries = again ? before.tries + 1 : 1;
        const wait = WAIT_WAKE_RETRIES[tries - 1];
        yield* Effect.logWarning(
          wait === undefined
            ? "Waiting on you news not delivered; left for the next message"
            : "Waiting on you news not delivered; kept for later",
        ).pipe(Effect.annotateLogs({ threadId, reason, tries }));
        if (wait === undefined) return yield* giveUp(threadId, tried);
        failing.set(threadId, { ids: tried, tries, notBefore: now + Duration.toMillis(wait) });
        yield* arm(threadId);
      });

    const delivery = (threadId: ThreadId, tried: ReadonlySet<WaitId>): SystemDelivery => ({
      steer: true,
      build: () =>
        Effect.gen(function* () {
          const { ids, due } = yield* owedStillDue(store, threadId);
          if (ids.length === 0) failing.delete(threadId);
          if (ids.length === 0 || !due) return undefined;
          if (yield* runtimes.queueHoldsFor(threadId)) {
            yield* retry(threadId);
            return undefined;
          }
          return { text: WAIT_NEWS_TEXT, wordsFrom: [] } satisfies UserInput;
        }),
      accepted: () => Effect.sync(() => void failing.delete(threadId)),
      failed: (turnId, reason) => failed(threadId, tried, turnId, reason),
    });

    const tell = (threadId: ThreadId): Effect.Effect<void> =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const { ids, due } = yield* owedStillDue(store, threadId);
          if (ids.length === 0) {
            failing.delete(threadId);
            return;
          }
          if (!due) return yield* arm(threadId);
          if (yield* runtimes.queueHoldsFor(threadId)) return yield* retry(threadId);
          yield* runtimes
            .requestSystemDelivery(threadId, WAIT_NEWS_KEY, delivery(threadId, new Set(ids)))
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
