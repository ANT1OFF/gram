import { useEffect, useSyncExternalStore } from "react";

import { retryUntilLoaded } from "./code-loads";
import { useSubscription } from "./effects";

/**
 * A part of the app left out of the first download: a dialog's body, a sheet, a view. The shell
 * preloads it once the window is idle after first paint (`usePreloadAfterPaint`), so it's usually
 * in hand before anyone opens it.
 */
export interface LazyPart<T> {
  /** Loads the module once; a failed load (a chunk gone after an update) is tried again next time. */
  readonly preload: () => Promise<T>;
  /** The module if it has loaded, without asking for it. */
  readonly current: () => T | undefined;
  /** Tells `listener` when the module loads. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * The module once loaded, asking for it while `wanted`, and again after a failure. A surface that
   * opens over the app passes its open flag, and opens once this returns the module: it then opens
   * the way it always did, with its enter transition and initial focus, rather than as an empty
   * frame that fills in. Named as a hook, not `use`, which the React Compiler takes for React's own
   * `use()` and lets run conditionally.
   */
  readonly useModule: (wanted: boolean) => T | undefined;
}

const parts: LazyPart<unknown>[] = [];

export function lazyPart<T>(load: () => Promise<T>): LazyPart<T> {
  let loaded: T | undefined;
  let loading: Promise<T> | undefined;
  const listeners = new Set<() => void>();
  const preload = () => {
    loading ??= load().then(
      (module) => {
        loaded = module;
        for (const listener of listeners) listener();
        return module;
      },
      (error: unknown) => {
        loading = undefined;
        throw error;
      },
    );
    return loading;
  };
  const current = () => loaded;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const useModule = (wanted: boolean) => {
    const module = useSyncExternalStore(subscribe, current, current);
    const missing = wanted && module === undefined;
    useEffect(() => {
      if (!missing) return;
      let wantedStill = true;
      let stop: (() => void) | undefined;
      preload().catch((error: unknown) => {
        console.error("lazy part: load", error);
        if (wantedStill) stop = retryUntilLoaded(preload);
      });
      return () => {
        wantedStill = false;
        stop?.();
      };
    }, [missing]);
    return module;
  };
  const part: LazyPart<T> = { preload, current, subscribe, useModule };
  parts.push(part);
  return part;
}

/** Every part made so far, for the shell's idle preload. */
export const lazyParts = (): readonly LazyPart<unknown>[] => parts;

/**
 * Cancels a lazy overlay that has been asked to open while its chunk is still in flight when
 * Escape is pressed, so a quick Escape before `<Dialog.Root open>` mounts never lets the overlay
 * appear once the chunk arrives.
 */
export function useCancelOnEscape(loading: boolean, cancel: () => void): void {
  useSubscription(() => {
    if (!loading) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [loading, cancel]);
}
