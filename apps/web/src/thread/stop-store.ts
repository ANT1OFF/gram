import type { ThreadId } from "@gram/contracts";
import { create } from "zustand";

import { errorMessage } from "@/api/errors";
import type { Api } from "@/api/types";
import { useThreadsStore } from "@/stores/threads";

interface StopState {
  readonly stoppedAt: Readonly<Record<string, number>>;
  stopped(threadId: ThreadId, at: number): void;
  refused(threadId: ThreadId, at: number): void;
}

export const useStopStore = create<StopState>()((set) => ({
  stoppedAt: {},
  stopped: (threadId, at) => set((s) => ({ stoppedAt: { ...s.stoppedAt, [threadId]: at } })),
  refused: (threadId, at) =>
    set((s) => {
      if (s.stoppedAt[threadId] !== at) return s;
      const { [threadId]: _refused, ...rest } = s.stoppedAt;
      return { stoppedAt: rest };
    }),
}));

/**
 * Stops the thread's turn as the user, which its stop receipt then names. A refused Stop leaves no
 * receipt, and the person is told why.
 */
export const stopTurn = async (api: Pick<Api, "interrupt">, threadId: ThreadId): Promise<void> => {
  const at = Date.now();
  useStopStore.getState().stopped(threadId, at);
  try {
    await api.interrupt(threadId);
  } catch (error) {
    useStopStore.getState().refused(threadId, at);
    useThreadsStore.getState().applyEvent({
      type: "notify",
      kind: "error",
      title: "Couldn't stop it",
      body: errorMessage(error),
    });
  }
};
