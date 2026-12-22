import { loadMarkdown } from "@/components/ai-elements/markdown-loader";
import { useMountEffect } from "@/lib/effects";

import { thisLinkIsConstrained } from "./constrained-link";

const ignore = () => {};

/**
 * Runs `load` once the page has loaded, painted and gone idle, unless the link is slow or metered.
 * Returns what cancels it.
 */
export function whenIdleAfterPaint(load: () => void): () => void {
  let idle: number | undefined;
  let frame1 = 0;
  let frame2 = 0;
  let stopped = false;
  const whenIdle = (run: () => void) => {
    idle =
      typeof requestIdleCallback === "function"
        ? requestIdleCallback(run, { timeout: 2000 })
        : window.setTimeout(run, 200);
  };
  const schedule = () => {
    frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        if (stopped || thisLinkIsConstrained()) return;
        whenIdle(() => {
          if (!stopped) load();
        });
      });
    });
  };
  const onLoad = () => {
    if (!stopped) schedule();
  };
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", onLoad, { once: true });
  return () => {
    stopped = true;
    window.removeEventListener("load", onLoad);
    cancelAnimationFrame(frame1);
    cancelAnimationFrame(frame2);
    if (idle === undefined) return;
    if (typeof cancelIdleCallback === "function") cancelIdleCallback(idle);
    else clearTimeout(idle);
  };
}

/**
 * Warms markdown only after first paint and page load have settled when landing on a thread route
 * (`/t/…`). Other routes (start, Settings, Usage, Memory) and closed panels, dialogs, sheets and
 * menus stay free of startup preload traffic and fetch their chunks on demand (or on pointer
 * approach / focus).
 */
export function usePreloadAfterPaint() {
  useMountEffect(() =>
    whenIdleAfterPaint(() => {
      if (window.location.pathname.startsWith("/t/")) loadMarkdown().catch(ignore);
    }),
  );
}
