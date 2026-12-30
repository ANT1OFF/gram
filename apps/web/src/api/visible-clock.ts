import type * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

/** What the clock reads of the page: whether it is shown, and when that changes. */
export interface PageVisibility {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

/**
 * `base` with its wall time stopped while `page` is hidden: it counts only the time the page is
 * shown. A browser runs a hidden tab's timers late, after a few minutes once a minute, so a
 * heartbeat timed on the real clock reads that delay as a server that stopped answering. Sleeping
 * and the nanosecond readings are `base`'s. `stop` stops following the page.
 */
export const visibleTimeClock = (
  base: Clock.Clock,
  page: PageVisibility,
): { readonly clock: Clock.Clock; readonly stop: () => void } => {
  let hiddenAt: number | undefined;
  let hiddenFor = 0;
  const follow = () => {
    const now = base.currentTimeMillisUnsafe();
    if (page.visibilityState === "hidden") hiddenAt ??= now;
    else if (hiddenAt !== undefined) {
      hiddenFor += now - hiddenAt;
      hiddenAt = undefined;
    }
    return now;
  };
  const millis = () => {
    const now = follow();
    return (hiddenAt ?? now) - hiddenFor;
  };
  follow();
  page.addEventListener("visibilitychange", follow);
  return {
    clock: {
      currentTimeMillisUnsafe: millis,
      currentTimeMillis: Effect.sync(millis),
      currentTimeNanosUnsafe: () => base.currentTimeNanosUnsafe(),
      currentTimeNanos: base.currentTimeNanos,
      monotonicTimeNanosUnsafe: () => base.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: base.monotonicTimeNanos,
      sleep: (duration) => base.sleep(duration),
    },
    stop: () => page.removeEventListener("visibilitychange", follow),
  };
};

/**
 * `base` with its wall time stopped while `awaiting`, for `mostMs` at a stretch: a heartbeat timed
 * on it waits that much longer for a frame that is known to be long.
 */
export const patientClock = (
  base: Clock.Clock,
  awaiting: () => boolean,
  mostMs: number,
): Clock.Clock => {
  let since: number | undefined;
  let waited = 0;
  const millis = () => {
    const now = base.currentTimeMillisUnsafe();
    if (awaiting()) {
      since ??= now;
      return now - waited - Math.min(now - since, mostMs);
    }
    if (since !== undefined) waited += Math.min(now - since, mostMs);
    since = undefined;
    return now - waited;
  };
  return {
    currentTimeMillisUnsafe: millis,
    currentTimeMillis: Effect.sync(millis),
    currentTimeNanosUnsafe: () => base.currentTimeNanosUnsafe(),
    currentTimeNanos: base.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => base.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: base.monotonicTimeNanos,
    sleep: (duration) => base.sleep(duration),
  };
};
