import type { ThreadId } from "@gram/contracts";
import { create } from "zustand";

const keyOf = (threadId: ThreadId, turn: string) => `${threadId}:${turn}`;

interface TurnFoldsState {
  chosen: ReadonlyMap<string, boolean>;
  choose(threadId: ThreadId, turn: string, open: boolean): void;
}

/**
 * The turns a reader opened (`true`) or folded (`false`) themselves. Here rather than in the row, which the transcript's list
 * unmounts on scroll and on leaving the thread, and only for as long as the app is open.
 */
export const useTurnFolds = create<TurnFoldsState>()((set) => ({
  chosen: new Map(),
  choose: (threadId, turn, open) =>
    set((s) => ({ chosen: new Map(s.chosen).set(keyOf(threadId, turn), open) })),
}));

/**
 * Whether a turn shows its steps: as the reader chose, else as `unfolded` says. A finished turn is
 * folded; one still running isn't, so what it has shown stays put, and it folds once, as it ends.
 */
export const isFoldOpen = (
  chosen: TurnFoldsState["chosen"],
  threadId: ThreadId,
  turn: string,
  unfolded: boolean,
): boolean => chosen.get(keyOf(threadId, turn)) ?? unfolded;
