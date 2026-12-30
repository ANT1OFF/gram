import type { ThreadId } from "@gram/contracts";

import { useApi } from "@/api/context";
import { isNotImplemented, isThreadNotFound } from "@/api/errors";
import { sleep } from "@/lib/sleep";
import { useSubscription } from "@/lib/effects";
import { useThreadsStore } from "@/stores/threads";

const AGAIN_MS = 5_000;

/**
 * Fetches the opened thread by itself while the list of all threads is on its way, which with
 * thousands of them takes a while, and keeps it fresh until the list and its events take over. That
 * is so at first, when the app is mounted again and after a lost connection.
 */
export function useThreadBeforeList(threadId: ThreadId): void {
  const api = useApi();
  const current = useThreadsStore((s) => s.current);
  useSubscription(() => {
    if (current) return undefined;
    const gone = new AbortController();
    void (async () => {
      while (!gone.signal.aborted) {
        try {
          const summary = await api.threadSummary(threadId);
          if (gone.signal.aborted) return;
          useThreadsStore.getState().showBeforeList(summary);
        } catch (error) {
          if (isNotImplemented(error) || isThreadNotFound(error)) return;
          console.warn("a thread before the list", error);
        }
        await sleep(AGAIN_MS);
      }
    })();
    return () => gone.abort();
  }, [api, current, threadId]);
}
