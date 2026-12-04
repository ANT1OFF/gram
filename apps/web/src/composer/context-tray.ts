import type { ThreadId } from "@gram/contracts";

import { useDiffCommentsStore, withDiffComments } from "@/stores/diff-comments";
import { usePagePicksStore, withPagePicks } from "@/stores/page-picks";
import { useTextNotesStore, withTextNotes } from "@/stores/text-notes";

/**
 * How many chips wait for the thread's next message, as it changes: diff comments, Preview picks
 * and notes on selected text. One tray, however many kinds go in it.
 */
export function useTrayCount(threadId: ThreadId): number {
  const comments = useDiffCommentsStore((s) => s.byThread[threadId]?.length ?? 0);
  const picks = usePagePicksStore((s) => s.byThread[threadId]?.length ?? 0);
  const notes = useTextNotesStore((s) => s.byThread[threadId]?.length ?? 0);
  return comments + picks + notes;
}

/** Whether chips wait for the next message, read now, for a send that can't wait a render. */
export const trayHolds = (threadId: ThreadId): boolean =>
  (useDiffCommentsStore.getState().byThread[threadId]?.length ?? 0) +
    (usePagePicksStore.getState().byThread[threadId]?.length ?? 0) +
    (useTextNotesStore.getState().byThread[threadId]?.length ?? 0) >
  0;

/**
 * Empties the tray into a send: `message` wraps what was typed with every chip, and `restore` puts
 * them back if the send fails.
 */
export function takeTray(threadId: ThreadId): {
  readonly message: (typed: string) => string;
  readonly restore: () => void;
} {
  const comments = useDiffCommentsStore.getState().take(threadId);
  const picks = usePagePicksStore.getState().take(threadId);
  const notes = useTextNotesStore.getState().take(threadId);
  return {
    message: (typed) =>
      withPagePicks(picks, withTextNotes(notes, withDiffComments(comments, typed))),
    restore: () => {
      useDiffCommentsStore.getState().restore(threadId, comments);
      usePagePicksStore.getState().restore(threadId, picks);
      useTextNotesStore.getState().restore(threadId, notes);
    },
  };
}
