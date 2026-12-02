import type { ThreadId } from "@gram/contracts";
import { MessageSquareQuote } from "lucide-react";
import type { RefObject } from "react";
import { createPortal } from "react-dom";

import { quoteOf, useTextNotesStore, type TextNoteSource } from "@/stores/text-notes";

import { usePassageSelection } from "./use-passage-selection";

/** Room kept between the pill and the selection, and from the window's edges. */
const GAP = 6;
const PILL_WIDTH = 160;

/**
 * "Note for the agent" beside text selected in `container` (a doc, a reply, a file preview): it
 * puts the passage in `threadId`'s composer as a chip, open for its note, beside the diff comments
 * waiting for the next message. Only passages inside an element matching `within` count, when given.
 */
export function SelectionNote({
  threadId,
  container,
  source,
  within,
}: {
  threadId: ThreadId;
  container: RefObject<HTMLElement | null>;
  source: TextNoteSource;
  within?: string | undefined;
}) {
  const { passage, clear } = usePassageSelection(container, within);
  if (passage === undefined) return null;
  const rect = passage.rect();
  const below = rect.bottom + GAP + 28 < window.innerHeight;
  const left = Math.min(
    Math.max(GAP, rect.left + rect.width / 2 - PILL_WIDTH / 2),
    window.innerWidth - PILL_WIDTH - GAP,
  );
  const take = () => {
    useTextNotesStore.getState().add(threadId, {
      id: crypto.randomUUID(),
      source,
      quote: quoteOf(passage.text),
      note: "",
    });
    document.getSelection()?.removeAllRanges();
    clear();
  };
  return createPortal(
    <button
      type="button"
      data-testid="selection-note"
      data-surface="overlay"
      style={{
        left,
        ...(below ? { top: rect.bottom + GAP } : { bottom: window.innerHeight - rect.top + GAP }),
      }}
      // Pressing it mustn't collapse the selection it is about.
      onPointerDown={(event) => event.preventDefault()}
      onClick={take}
      className="fixed z-50 flex h-7 items-center gap-1.5 rounded-full border border-edge bg-popover px-2.5 text-meta text-popover-foreground shadow-overlay outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <MessageSquareQuote aria-hidden className="size-icon-row shrink-0 text-info" />
      Note for the agent
    </button>,
    document.body,
  );
}
