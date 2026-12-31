import type { ServerEvent } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** What the companion's sign-in may see of a thread, provided to every call on its socket. */
export interface CompanionReachShape {
  /** Whether the companion may see `threadId`: one in a workspace, or one it started itself. */
  readonly reaches: (threadId: string) => Effect.Effect<boolean>;
  /** The same, from the thread's own record. */
  readonly reachesThread: (thread: {
    readonly id: string;
    readonly workspaceId?: string | undefined;
  }) => boolean;
}

/**
 * Present only on the companion's socket (`CompanionGuard` provides it), where a stream that
 * isn't about one named thread, such as the app's events, keeps to the
 * threads the companion reaches.
 */
export class CompanionReach extends Context.Service<CompanionReach, CompanionReachShape>()(
  "@gram/server/CompanionReach",
) {}

const threadOf = (event: ServerEvent): string | undefined => {
  if (event.type === "thread.upsert") return event.thread.id;
  if (!("threadId" in event)) return undefined;
  return typeof event.threadId === "string" ? event.threadId : undefined;
};

/**
 * One subscription's filter of the app's events for the companion: the snapshot and each event
 * about a thread keep only the threads it reaches; events about no thread pass.
 */
export const companionEvents = (reach: CompanionReachShape) => {
  const known = new Map<string, boolean>();
  const reaches = (threadId: string) => {
    const held = known.get(threadId);
    return held === undefined
      ? Effect.tap(reach.reaches(threadId), (yes) => Effect.sync(() => known.set(threadId, yes)))
      : Effect.succeed(held);
  };
  return (event: ServerEvent): Effect.Effect<ReadonlyArray<ServerEvent>> => {
    if (event.type === "threads.snapshot") {
      const threads = event.threads.filter((summary) => {
        const yes = reach.reachesThread(summary.thread);
        known.set(summary.thread.id, yes);
        return yes;
      });
      return Effect.succeed([{ ...event, threads }]);
    }
    if (event.type === "thread.upsert") {
      const yes = reach.reachesThread(event.thread);
      known.set(event.thread.id, yes);
      return Effect.succeed(yes ? [event] : []);
    }
    const threadId = threadOf(event);
    if (threadId === undefined) return Effect.succeed([event]);
    return Effect.map(reaches(threadId), (yes) => (yes ? [event] : []));
  };
};
