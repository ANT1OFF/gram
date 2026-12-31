import type { ThreadId } from "@gram/contracts";
import { create } from "zustand";

const KEPT = "gram.trace-timing";

const kept = (): boolean => {
  try {
    return localStorage.getItem(KEPT) === "on";
  } catch {
    return false;
  }
};

interface TraceViewState {
  readonly open: Readonly<Record<string, { readonly turn: string | undefined }>>;
  readonly timing: boolean;
  setTiming: (on: boolean) => void;
  show: (threadId: ThreadId, turn?: string) => void;
  close: (threadId: ThreadId) => void;
}

export const useTraceViewStore = create<TraceViewState>()((set) => ({
  open: {},
  timing: kept(),
  setTiming: (timing) => {
    try {
      localStorage.setItem(KEPT, timing ? "on" : "off");
    } catch (_keptForThisPageOnly) {}
    set({ timing });
  },
  show: (threadId, turn) => set((s) => ({ open: { ...s.open, [threadId]: { turn } } })),
  close: (threadId) =>
    set((s) => {
      if (s.open[threadId] === undefined) return s;
      const { [threadId]: _closed, ...open } = s.open;
      return { open };
    }),
}));
