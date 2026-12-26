import { create } from "zustand";

import { sleep } from "./sleep";

/**
 * Why a part of the app that loads on its own is missing: `updated` when the server's page starts
 * from another entry file, which every release does since file names carry a hash of what they load,
 * so only a reload brings the part back;
 * `unloaded` when the release is the same and trying again hasn't helped.
 */
export type MissingCode = "updated" | "unloaded";

export const useMissingCode = create<{ readonly missing: MissingCode | undefined }>(() => ({
  missing: undefined,
}));

const FIRST_RETRIES_MS = [1_000, 4_000, 15_000];
const LATER_RETRY_MS = 60_000;
const SAY_AFTER_TRIES = 3;
const PAGE_TIMEOUT_MS = 10_000;

const entriesOf = (page: Document) =>
  [...page.querySelectorAll('script[type="module"][src]')].map((script) =>
    script.getAttribute("src"),
  );

const askWhichRelease = async (): Promise<"same" | "moved" | "unknown"> => {
  const mine = entriesOf(document);
  if (mine.length === 0) return "unknown";
  try {
    const response = await fetch(location.href, {
      cache: "no-store",
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    if (!response.ok) return "unknown";
    const theirs = entriesOf(new DOMParser().parseFromString(await response.text(), "text/html"));
    if (theirs.length === 0) return "unknown";
    return mine.every((entry) => theirs.includes(entry)) ? "same" : "moved";
  } catch {
    return "unknown";
  }
};

let reading: ReturnType<typeof askWhichRelease> | undefined;
const release = () =>
  (reading ??= askWhichRelease().finally(() => {
    reading = undefined;
  }));

/**
 * Tries `load` again until it works or the returned function is called, sooner when the window
 * regains focus or the network. A file that was missing for a moment (a release on its way out to
 * several servers) comes back by itself; meanwhile `useMissingCode` says what a person can do.
 */
export function retryUntilLoaded(load: () => Promise<unknown>): () => void {
  let tries = 0;
  let stopped = false;
  let trying = false;
  const stop = () => {
    stopped = true;
    window.removeEventListener("focus", attempt);
    window.removeEventListener("online", attempt);
  };
  const say = async () => {
    const found = await release();
    if (stopped) return;
    if (found === "moved") useMissingCode.setState({ missing: "updated" });
    else if (found === "same" && tries >= SAY_AFTER_TRIES)
      useMissingCode.setState({ missing: "unloaded" });
  };
  const wait = async () => {
    const triesBefore = tries;
    void say();
    await sleep(FIRST_RETRIES_MS[tries] ?? LATER_RETRY_MS);
    if (tries === triesBefore) attempt();
  };
  function attempt() {
    if (stopped || trying) return;
    trying = true;
    load().then(
      () => {
        if (stopped) return;
        stop();
        useMissingCode.setState({ missing: undefined });
      },
      () => {
        trying = false;
        tries += 1;
        if (!stopped) void wait();
      },
    );
  }
  window.addEventListener("focus", attempt);
  window.addEventListener("online", attempt);
  void wait();
  return stop;
}

/**
 * Notices any lazily loaded file that fails, whoever asked for it, by Vite's own event, and says so
 * when the reason is a new release. The code that asked still gets the error.
 */
export function watchCodeLoads(): () => void {
  let watching = true;
  const failed = () => {
    void release().then((found) => {
      if (watching && found === "moved") useMissingCode.setState({ missing: "updated" });
    });
  };
  window.addEventListener("vite:preloadError", failed);
  return () => {
    watching = false;
    window.removeEventListener("vite:preloadError", failed);
  };
}
