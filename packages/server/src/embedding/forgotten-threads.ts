import * as Effect from "effect/Effect";
import type { ThreadId } from "@gram/contracts";
import type { SinkRecord } from "./event-sink.ts";
import { type Outbox, withoutThread } from "./outbox.ts";

/** The threads deleted for good since the sink opened, of which it records nothing more. */
export const makeForgottenThreads = (outbox: Outbox, dropped: (threadId: ThreadId) => void) => {
  const forgotten = new Set<string>();
  return {
    has: (threadId: ThreadId): boolean => forgotten.has(threadId),
    /** `events` with nothing those threads say. */
    without: (events: ReadonlyArray<SinkRecord>): ReadonlyArray<SinkRecord> =>
      forgotten.size === 0
        ? events
        : events.map((event) =>
            event.threadId !== undefined && forgotten.has(event.threadId)
              ? withoutThread(event, event.threadId)
              : event,
          ),
    /** Drops what the outbox keeps of the thread; false when that couldn't be written. */
    forget: (threadId: ThreadId): Effect.Effect<boolean> =>
      Effect.sync(() => {
        forgotten.add(threadId);
        dropped(threadId);
        outbox.forget(threadId);
        return true;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("event sink: a deleted thread's events are still kept", cause).pipe(
            Effect.as(false),
          ),
        ),
      ),
  };
};
