import type { ThreadId } from "@gram/contracts";

import { useApi } from "@/api/context";
import { sleep } from "@/lib/sleep";
import { useSubscription } from "@/lib/effects";
import { useThreadsStore } from "@/stores/threads";

const AGAIN_MS = 5_000;

/**
 * Fetches the long texts the list of threads came without (`ThreadSummary.light`), for as long as
 * the thread is shown: true until they are here, when what the thread says of them isn't all.
 */
export function useWholeThread(threadId: ThreadId): boolean {
  const api = useApi();
  const light = useThreadsStore((s) => s.byId[threadId]?.light === true);
  useSubscription(() => {
    if (!light) return undefined;
    const gone = new AbortController();
    void (async () => {
      while (!gone.signal.aborted) {
        try {
          const thread = await api.wholeThread(threadId);
          if (gone.signal.aborted) return;
          useThreadsStore.getState().applyEvent({ type: "thread.upsert", thread });
          const olderThanTheList = useThreadsStore.getState().byId[threadId]?.light === true;
          if (!olderThanTheList) return;
        } catch (error) {
          console.warn("a thread's long texts", error);
        }
        await sleep(AGAIN_MS);
      }
    })();
    return () => gone.abort();
  }, [api, light, threadId]);
  return light;
}
