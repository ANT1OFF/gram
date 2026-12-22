import type { ThreadId } from "@gram/contracts";
import { createContext, useContext, useMemo } from "react";

import { useActivity, type ActivityScope } from "@/stores/activity";
import { useThreadsStore } from "@/stores/threads";

/**
 * How much of a thread its transcript draws, where the page that shows it says so:
 * `simple` is a plain chat, what the person said and what they were told; `detailed` is everything
 * the agent did. Without one the transcript goes by the reader's own "Show activity".
 */
export type TranscriptView = "simple" | "detailed";

export interface TranscriptViewValue {
  readonly view: TranscriptView | undefined;
  /** Opens the detailed view, where the page has a way to; a turn that said nothing offers it. */
  readonly showDetails?: (() => void) | undefined;
  /** The reader chose `view` ("Show activity") rather than the page. */
  readonly chosen?: true;
}

export const TranscriptViewContext = createContext<TranscriptViewValue>({ view: undefined });

export interface TranscriptShows {
  /** None of how the agent got there: activity hidden, which `simple` goes further than. */
  readonly conversationOnly: boolean;
  readonly simple: boolean;
  readonly showDetails: (() => void) | undefined;
}

export function useTranscriptView(): TranscriptShows {
  const { view, showDetails } = useContext(TranscriptViewContext);
  const own = useActivity((s) => !s.thread);
  return {
    conversationOnly: view === undefined ? own : view === "simple",
    simple: view === "simple",
    showDetails,
  };
}

/** Which of the reader's two choices `threadId`'s transcript goes by. */
export const useActivityScope = (threadId: ThreadId | undefined): ActivityScope =>
  useThreadsStore((s) =>
    threadId !== undefined && s.byId[threadId]?.thread.role === "orchestrator"
      ? "orchestrator"
      : "thread",
  );

/**
 * The view `threadId`'s transcript is drawn in: the page's, where it names one; for an
 * orchestrator's chat the plain chat, until the reader shows its activity.
 */
export function useThreadTranscriptView(threadId: ThreadId): TranscriptViewValue {
  const page = useContext(TranscriptViewContext);
  const orchestrator = useActivityScope(threadId) === "orchestrator";
  const shown = useActivity((s) => s.orchestrator);
  return useMemo(
    () =>
      page.view !== undefined || !orchestrator
        ? page
        : {
            view: shown ? "detailed" : "simple",
            showDetails: () => useActivity.getState().set("orchestrator", true),
            chosen: true,
          },
    [page, orchestrator, shown],
  );
}
