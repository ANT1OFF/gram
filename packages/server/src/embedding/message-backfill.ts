import { ThreadId } from "@gram/contracts";
import { SINK_MESSAGE_EVENT_MAX_BYTES } from "@gram/contracts/server";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type { StoredMessage, StoredMessageSelect } from "../persistence/thread-store.ts";
import { backfillPage } from "./backfill-page.ts";
import { messageEvent, wasCut } from "./message-event.ts";
import type { Outbox } from "./outbox.ts";

/** How many of a thread's stored messages the sink reads at a time. */
export const MESSAGES_PAGE = 50;

const CUT_MESSAGES_PAGE = 10;

/** What `sendStoredMessages` reads, and how it paces itself. */
export interface StoredMessagesOptions<R> {
  readonly outbox: Outbox;
  readonly read: (
    threadId: ThreadId,
    select: StoredMessageSelect,
  ) => Effect.Effect<ReadonlyArray<StoredMessage>>;
  readonly isOn: Effect.Effect<boolean, never, R>;
  /** The most one `message` event may be. */
  readonly messageMaxBytes: number;
  /** As `EventSinkOptions.messagesKept`. */
  readonly messagesKept: boolean | undefined;
  readonly batchBytes: number;
  /** The open threads, the oldest first. */
  readonly threadIds: Effect.Effect<ReadonlyArray<string>>;
  readonly scoped: (threadId: ThreadId) => {
    readonly threadId: ThreadId;
    readonly workspaceId?: string;
  };
  readonly streaming: (threadId: ThreadId) => ReadonlySet<string>;
  /** Whether the thread was removed since it was planned. */
  readonly gone: (threadId: ThreadId) => boolean;
  readonly owed: (threadId: ThreadId, stored: StoredMessage) => boolean;
  /** Told at each step whether there is more to send. */
  readonly going: (more: boolean) => void;
  readonly recorded: Effect.Effect<unknown>;
  readonly pause: Duration.Duration;
  readonly recheck: Duration.Duration;
  readonly retry: Duration.Duration;
}

/**
 * Sends the messages stored before the receiver was sent any, a page at a time, for as long as it
 * runs. Once an event may be larger than it was, the messages that were cut to fit go again.
 */
export const sendStoredMessages = <R>(
  options: StoredMessagesOptions<R>,
): Effect.Effect<never, never, R> => {
  const { outbox, messageMaxBytes, scoped } = options;

  const plan = Effect.gen(function* () {
    const planned = outbox.backfillPlanned();
    const before = outbox.messageBytes() ?? SINK_MESSAGE_EVENT_MAX_BYTES;
    if (planned && before === messageMaxBytes) return;
    const threadIds = yield* options.threadIds;
    if (!planned) outbox.planBackfill(threadIds, messageMaxBytes);
    else if (before > messageMaxBytes) outbox.setMessageBytes(messageMaxBytes);
    else outbox.setMessageBytes(messageMaxBytes, { bytes: before, threadIds });
  });

  const step = Effect.gen(function* () {
    if (!(yield* options.isOn)) return "wait" as const;
    yield* plan;
    const next = outbox.backfillNext();
    options.going(next !== undefined);
    if (next === undefined) return "done" as const;
    if (outbox.last() > outbox.confirmed()) return "wait" as const;
    const { afterSeq, cutAt } = next;
    const threadId = ThreadId.make(next.threadId);
    const streamingBefore = options.streaming(threadId);
    const limit = cutAt === undefined ? MESSAGES_PAGE : CUT_MESSAGES_PAGE;
    const page = yield* options.read(threadId, {
      afterSeq,
      limit,
      ...(cutAt === undefined ? {} : { leastBytes: Math.floor(cutAt / 2) }),
    });
    const now = yield* Clock.currentTimeMillis;
    const outcome = yield* Effect.sync(() => {
      if (options.gone(threadId)) {
        outbox.appendBackfill(threadId, [], "done");
        return "wait" as const;
      }
      const streamingNow = options.streaming(threadId);
      const taken = backfillPage(
        { page, afterSeq, limit },
        {
          streaming: (id) => streamingBefore.has(id) || streamingNow.has(id),
          event: (stored) =>
            messageEvent(scoped(threadId), stored, now, messageMaxBytes, options.messagesKept),
          batchBytes: options.batchBytes,
          owed: (stored) =>
            (cutAt === undefined || wasCut(scoped(threadId), stored, now, cutAt)) &&
            options.owed(threadId, stored),
        },
      );
      outbox.appendBackfill(
        threadId,
        taken.events.map((event) => ({ ...event, at: now })),
        taken.afterSeq,
      );
      const looked = cutAt !== undefined && taken.afterSeq !== afterSeq;
      return looked && taken.events.length === 0 ? ("next" as const) : ("wait" as const);
    });
    if (outcome === "wait") yield* options.recorded;
    return outcome;
  });

  return Effect.gen(function* () {
    while (true) {
      const outcome = yield* step.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logError("event sink: stored messages could not be sent", cause).pipe(
                Effect.as("failed" as const),
              ),
        ),
      );
      if (outcome === "next") yield* Effect.yieldNow;
      else if (outcome === "done") yield* Effect.sleep(options.recheck);
      else yield* Effect.sleep(outcome === "failed" ? options.retry : options.pause);
    }
  });
};
