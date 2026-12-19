import { useCallback, useEffect, useEffectEvent, useState } from "react";

/** `value`, once it has held still for `ms` (at once when `ms` is 0): a search box's query. */
export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (ms <= 0) return;
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return ms <= 0 ? value : debounced;
}

/**
 * `on`, once it has stayed on for `ms`; off again at once: a pending action's words, shown only when
 * the action is slow enough to need them.
 */
export function useDelayed(on: boolean, ms: number): boolean {
  const [reached, setReached] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setReached(true), ms);
    return () => {
      clearTimeout(timer);
      setReached(false);
    };
  }, [on, ms]);
  return on && reached;
}

/**
 * A mark shown for `ms` and then cleared, such as "Copied": `flash(value)` shows `value`, and a
 * second flash restarts the time.
 */
export function useFlash<T = true>(ms: number): [T | undefined, (value: T) => void] {
  const [shown, setShown] = useState<{ value: T } | undefined>();
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(undefined), ms);
    return () => clearTimeout(timer);
  }, [shown, ms]);
  const flash = useCallback((value: T) => setShown({ value }), []);
  return [shown?.value, flash];
}

/** Resolves once the browser has drawn the next frame, for work that awaits a paint in a loop. */
export const painted = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Calls `fire` again and again while `enabled`, waiting `delay()` before each call, so every wait
 * can differ: the companion's blink every few seconds.
 */
export function useRepeatingTimeout(enabled: boolean, delay: () => number, fire: () => void): void {
  const wait = useEffectEvent(delay);
  const call = useEffectEvent(fire);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      timer = setTimeout(() => {
        call();
        arm();
      }, wait());
    };
    arm();
    return () => clearTimeout(timer);
  }, [enabled]);
}

/**
 * Runs `run` at most once per animation frame, with the latest value pushed since the last frame:
 * pointer moves turned into one style write a frame. `cancel` drops a pending call.
 */
export function createFrameCoalescer<T>(run: (value: T) => void): {
  push(value: T): void;
  cancel(): void;
} {
  let frame: number | undefined;
  let latest: T;
  return {
    push(value) {
      latest = value;
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        run(latest);
      });
    },
    cancel() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    },
  };
}
