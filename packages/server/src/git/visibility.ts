import type { ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { EventHub, isThreadRemoved } from "../events/event-hub.ts";
import type { Attention } from "./poll-cadence.ts";

export interface WindowView {
  readonly threadIds: ReadonlyArray<ThreadId>;
  readonly sidebarCollapsed: boolean;
  /** On screen rather than minimised or hidden; assumed so when not said. */
  readonly visible?: boolean;
  /** The person is in the window (not just its focus: see the web app's `isPresent`); assumed so when not said. */
  readonly focused?: boolean;
  /**
   * With `focused: false` for a window still in front: how long ago the person last touched it.
   * The threads they leave this way are dated from then rather than from when it was noticed.
   */
  readonly idleMs?: number;
  /** The thread in the window's focused pane. */
  readonly focusedThreadId?: ThreadId;
}

/** Threads whose chips can be seen again: every thread when a sidebar expands. */
export type Revealed = "all" | ReadonlyArray<ThreadId>;

const allCollapsed = (windows: ReadonlyArray<WindowView>) =>
  windows.length > 0 && windows.every((w) => w.sidebarCollapsed);

/**
 * Every window's sidebar is collapsed and no pane shows the thread, so none of its git chips is on
 * screen. With no window registered (headless, tests) nothing is gated.
 */
export const rebaseGated = (windows: ReadonlyArray<WindowView>, threadId: ThreadId): boolean =>
  allCollapsed(windows) && windows.every((w) => !w.threadIds.includes(threadId));

/** What became visible between two views: all threads on an expand, else newly shown panes. */
export const newlyVisible = (
  before: ReadonlyArray<WindowView>,
  after: ReadonlyArray<WindowView>,
): Revealed => {
  if (!allCollapsed(after)) return allCollapsed(before) ? "all" : [];
  if (!allCollapsed(before)) return [];
  const shown = new Set(before.flatMap((w) => w.threadIds));
  return [...new Set(after.flatMap((w) => w.threadIds))].filter((id) => !shown.has(id));
};

const focusedThreads = (windows: ReadonlyArray<WindowView>): ReadonlySet<ThreadId> =>
  new Set(
    windows.flatMap((w) =>
      w.visible !== false && w.focused !== false && w.focusedThreadId !== undefined
        ? [w.focusedThreadId]
        : [],
    ),
  );

/**
 * When the person left `threadId`, given the views after they did: `now`, less the idle time of a
 * window still in front of it. Of two such windows, the one touched last.
 */
export const leftAt = (
  after: ReadonlyArray<WindowView>,
  threadId: ThreadId,
  now: number,
): number => {
  const idle = after.flatMap((w) =>
    w.focusedThreadId === threadId && w.focused === false && w.idleMs !== undefined
      ? [w.idleMs]
      : [],
  );
  return idle.length === 0 ? now : now - Math.max(0, Math.min(...idle));
};

/**
 * How closely `threadId` is being looked at. With no window registered (headless, tests) every
 * thread counts as listed, as nothing is gated then either.
 */
export const attentionOf = (windows: ReadonlyArray<WindowView>, threadId: ThreadId): Attention => {
  if (focusedThreads(windows).has(threadId)) return "focused";
  const onScreen = windows.filter((w) => w.visible !== false);
  if (onScreen.some((w) => w.threadIds.includes(threadId))) return "shown";
  if (windows.length === 0 || onScreen.some((w) => !w.sidebarCollapsed)) return "listed";
  return rebaseGated(windows, threadId) ? "hidden" : "listed";
};

export class ThreadVisibility extends Context.Service<
  ThreadVisibility,
  {
    /** Every registered window's view, after any window changes. */
    readonly update: (windows: ReadonlyArray<WindowView>) => Effect.Effect<void>;
    readonly rebaseGated: (threadId: ThreadId) => Effect.Effect<boolean>;
    /** Threads to refresh now, because their chips just came on screen. */
    readonly revealed: Stream.Stream<Revealed>;
    readonly attention: (threadId: ThreadId) => Effect.Effect<Attention>;
    /** Epoch ms the user was last in the thread; now, while they still are. */
    readonly lastFocusedAt: (threadId: ThreadId) => Effect.Effect<number | undefined>;
    /** Each thread the user moves into: a click, a pane switch, a window coming to the front. */
    readonly focusChanges: Stream.Stream<ThreadId>;
    /** Each thread the user moves out of, with when: the other side of `focusChanges`. */
    readonly focusLeaves: Stream.Stream<{ readonly threadId: ThreadId; readonly at: number }>;
  }
>()("@gram/server/ThreadVisibility") {
  static readonly layer = Layer.effect(
    ThreadVisibility,
    Effect.gen(function* () {
      let windows: ReadonlyArray<WindowView> = [];
      const reveals = yield* PubSub.unbounded<Revealed>();
      const focuses = yield* PubSub.unbounded<ThreadId>();
      const leaves = yield* PubSub.unbounded<{
        readonly threadId: ThreadId;
        readonly at: number;
      }>();
      const leftAts = new Map<ThreadId, number>();
      const removed = new Set<ThreadId>();
      const hub = yield* Effect.serviceOption(EventHub);
      if (Option.isSome(hub)) {
        yield* hub.value.internalEvents(isThreadRemoved, "thread visibility").pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              removed.add(event.threadId);
              leftAts.delete(event.threadId);
            }),
          ),
          Effect.forkScoped,
        );
      }
      const focusedLive = (views: ReadonlyArray<WindowView>) =>
        new Set([...focusedThreads(views)].filter((id) => !removed.has(id)));
      return {
        update: (next) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const revealed = newlyVisible(windows, next);
            const before = focusedLive(windows);
            const after = focusedLive(next);
            windows = next;
            for (const id of before) {
              if (after.has(id)) continue;
              const at = leftAt(next, id, now);
              leftAts.set(id, at);
              yield* PubSub.publish(leaves, { threadId: id, at });
            }
            if (revealed === "all" || revealed.length > 0) yield* PubSub.publish(reveals, revealed);
            for (const id of after) if (!before.has(id)) yield* PubSub.publish(focuses, id);
          }),
        rebaseGated: (threadId) => Effect.sync(() => rebaseGated(windows, threadId)),
        revealed: Stream.fromPubSub(reveals),
        attention: (threadId) => Effect.sync(() => attentionOf(windows, threadId)),
        lastFocusedAt: (threadId) =>
          Effect.map(Clock.currentTimeMillis, (now) =>
            focusedLive(windows).has(threadId) ? now : leftAts.get(threadId),
          ),
        focusChanges: Stream.fromPubSub(focuses),
        focusLeaves: Stream.fromPubSub(leaves),
      };
    }),
  );
}
