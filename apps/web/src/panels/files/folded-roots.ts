import { create } from "zustand";

interface FoldedRoots {
  readonly byThread: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly toggle: (threadId: string, root: string) => void;
  readonly unfold: (threadId: string, root: string) => void;
}

/**
 * The repo roots folded in each thread's Files tree. Kept apart from `useFilesStore`, which pages
 * that only read a thread's files load too, so the tree's own state stays in the Files panel.
 */
export const useFoldedRoots = create<FoldedRoots>()((set) => ({
  byThread: {},
  toggle: (threadId, root) =>
    set((s) => {
      const folded = s.byThread[threadId] ?? [];
      const next = folded.includes(root) ? folded.filter((p) => p !== root) : [...folded, root];
      return { byThread: { ...s.byThread, [threadId]: next } };
    }),
  unfold: (threadId, root) =>
    set((s) => ({
      byThread: {
        ...s.byThread,
        [threadId]: (s.byThread[threadId] ?? []).filter((path) => path !== root),
      },
    })),
}));
