import type { ThreadId } from "@gram/contracts";
import { MessageCircleMore, MessageSquareQuote } from "lucide-react";
import type { PointerEvent, RefObject } from "react";
import { createPortal } from "react-dom";

import { useServes } from "@/api/use-serves";
import { openSideChat } from "@/side-chat/side-chat-store";
import { useLayoutStore } from "@/stores/layout";
import { quoteOf, useTextNotesStore, type TextNoteSource } from "@/stores/text-notes";

import { usePassageSelection } from "./use-passage-selection";

const GAP = 6;
const NOTE_WIDTH = 160;
const ASK_WIDTH = 150;

const PILL_BUTTON =
  "flex h-full items-center gap-1.5 rounded-full px-2.5 whitespace-nowrap outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

const keepSelection = (event: PointerEvent) => event.preventDefault();

/**
 * "Note for the agent" beside text selected in `container` (a doc, a reply, a file preview): it
 * puts the passage in `threadId`'s composer as a chip, open for its note, beside the diff comments
 * waiting for the next message. For the thread in view, "Ask in side chat" beside it asks about the
 * passage without the agent hearing of it. Only passages inside an element matching `within` count, when given.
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
  const served = useServes("sideChat.ask");
  const inView = useLayoutStore(
    (s) => s.panelBarred !== true && s.grid.panes[s.grid.focused] === threadId,
  );
  const asks = served && inView;
  if (passage === undefined) return null;
  const rect = passage.rect();
  const below = rect.bottom + GAP + 28 < window.innerHeight;
  const width = NOTE_WIDTH + (asks ? ASK_WIDTH : 0);
  const left = Math.min(
    Math.max(GAP, rect.left + rect.width / 2 - width / 2),
    window.innerWidth - width - GAP,
  );
  const quote = quoteOf(passage.text);
  const done = () => {
    document.getSelection()?.removeAllRanges();
    clear();
  };
  const take = () => {
    useTextNotesStore.getState().add(threadId, {
      id: crypto.randomUUID(),
      source,
      quote,
      note: "",
    });
    done();
  };
  const ask = () => {
    openSideChat(threadId, quote);
    done();
  };
  return createPortal(
    <div
      data-surface="overlay"
      style={{
        left,
        ...(below ? { top: rect.bottom + GAP } : { bottom: window.innerHeight - rect.top + GAP }),
      }}
      onPointerDown={keepSelection}
      className="fixed z-50 flex h-7 items-center rounded-full border border-edge bg-popover text-meta text-popover-foreground shadow-overlay"
    >
      <button type="button" data-testid="selection-note" onClick={take} className={PILL_BUTTON}>
        <MessageSquareQuote aria-hidden className="size-icon-row shrink-0 text-info" />
        Note for the agent
      </button>
      {asks && (
        <button type="button" data-testid="selection-ask" onClick={ask} className={PILL_BUTTON}>
          <MessageCircleMore aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
          Ask in side chat
        </button>
      )}
    </div>,
    document.body,
  );
}
