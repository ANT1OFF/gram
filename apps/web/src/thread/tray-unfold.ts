import type { ThreadId } from "@gram/contracts";
import { create } from "zustand";

/**
 * Asks a thread's tray to unfold: the workspace head's badge opens the orchestrator with its tray
 * open. An ask waits until a tray of that thread takes it, since the pane may not be open yet.
 */
export const useTrayUnfold = create<{
  readonly asked: Readonly<Record<string, number>>;
  readonly unfold: (threadId: ThreadId) => void;
  /** The tray has unfolded for the ask `nonce`; a newer one is kept. */
  readonly taken: (threadId: ThreadId, nonce: number) => void;
}>((set) => ({
  asked: {},
  unfold: (threadId) => set((s) => ({ asked: { ...s.asked, [threadId]: Date.now() } })),
  taken: (threadId, nonce) =>
    set((s) => {
      if (s.asked[threadId] !== nonce) return {};
      const { [threadId]: _taken, ...rest } = s.asked;
      return { asked: rest };
    }),
}));
