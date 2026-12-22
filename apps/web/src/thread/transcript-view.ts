import { createContext, useContext } from "react";

import { useConversationOnly } from "@/stores/conversation-only";

/**
 * How much of a thread its transcript draws, where the page that shows it says so:
 * `simple` is a plain chat, what the person said and what they were told; `detailed` is everything
 * the agent did. Without one the transcript goes by the reader's own "Conversation only".
 */
export type TranscriptView = "simple" | "detailed";

export interface TranscriptViewValue {
  readonly view: TranscriptView | undefined;
  /** Opens the detailed view, where the page has a way to; a turn that said nothing offers it. */
  readonly showDetails?: (() => void) | undefined;
}

export const TranscriptViewContext = createContext<TranscriptViewValue>({ view: undefined });

export interface TranscriptShows {
  /** None of how the agent got there: "Conversation only", which `simple` goes further than. */
  readonly conversationOnly: boolean;
  readonly simple: boolean;
  readonly showDetails: (() => void) | undefined;
}

export function useTranscriptView(): TranscriptShows {
  const { view, showDetails } = useContext(TranscriptViewContext);
  const own = useConversationOnly((s) => s.on);
  return {
    conversationOnly: view === undefined ? own : view === "simple",
    simple: view === "simple",
    showDetails,
  };
}
