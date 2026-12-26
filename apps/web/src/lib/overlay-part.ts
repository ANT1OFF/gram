import { useSyncExternalStore } from "react";

import { showUnloaded } from "@/stores/unloaded";

import { useSubscription } from "./effects";
import { useCancelOnEscape, type LazyPart } from "./lazy-part";

/**
 * The code of an overlay the person asked to open, or undefined until it is here. Escape calls it
 * off meanwhile. If the code can't load, `close` takes the request back, so the next press asks
 * again, and a notice offers to reload.
 */
export function useOverlayPart<T>(
  part: LazyPart<T>,
  requested: boolean,
  close: () => void,
): T | undefined {
  const module = useSyncExternalStore(part.subscribe, part.current, part.current);
  const loading = requested && module === undefined;
  useCancelOnEscape(loading, close);
  useSubscription(() => {
    if (!loading) return;
    let waiting = true;
    part.preload().catch((error: unknown) => {
      console.error("overlay part: load", error);
      if (!waiting) return;
      close();
      showUnloaded();
    });
    return () => {
      waiting = false;
    };
  }, [part, loading, close]);
  return module;
}
