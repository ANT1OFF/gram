import type { ThreadId } from "@gram/contracts";
import { MessageSquareQuote, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils";
import { useArrivals } from "@/motion";
import { quoteLabel, useTextNotes, useTextNotesStore, type TextNote } from "@/stores/text-notes";

/**
 * The thread's notes on selected text waiting for the next message, one chip each beside the diff
 * comments: the quote, with where it came from and the note on hover. A new note's chip opens for
 * writing it; a click opens one again. × drops it.
 */
export function TextNoteChips({ threadId, className }: { threadId: ThreadId; className?: string }) {
  const notes = useTextNotes(threadId);
  const editing = useTextNotesStore((s) => s.editing[threadId]);
  const arrivals = useArrivals(
    notes.map((note) => note.id),
    true,
  );
  if (notes.length === 0) return null;
  return (
    <ul aria-label="Notes on selected text" className={cn("flex flex-wrap gap-1", className)}>
      {notes.map((note) =>
        note.id === editing ? (
          <NoteEditor key={note.id} threadId={threadId} note={note} />
        ) : (
          <NoteChip key={note.id} threadId={threadId} note={note} arrived={arrivals.has(note.id)} />
        ),
      )}
    </ul>
  );
}

const sourceWords = (note: TextNote) =>
  note.source.kind === "reply" ? "From a reply" : `From ${note.source.label}`;

function NoteChip({
  threadId,
  note,
  arrived,
}: {
  threadId: ThreadId;
  note: TextNote;
  arrived: boolean;
}) {
  const label = quoteLabel(note.quote, 40);
  return (
    <li
      data-testid="text-note-chip"
      className={cn(
        "flex max-w-full min-w-0 items-center gap-1 rounded-md border border-border text-meta",
        arrived && "gram-swap",
      )}
    >
      <button
        type="button"
        title={[sourceWords(note), `“${quoteLabel(note.quote, 200)}”`, note.note]
          .filter((line) => line.trim() !== "")
          .join("\n")}
        onClick={() => useTextNotesStore.getState().setEditing(threadId, note.id)}
        className="flex min-w-0 items-center gap-1.5 rounded-md py-0.5 ps-1.5 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <MessageSquareQuote aria-hidden className="size-icon-row shrink-0 text-info" />
        <span className="truncate">“{label}”</span>
      </button>
      <button
        type="button"
        aria-label={`Remove the note on “${label}”`}
        className="me-1.5 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => useTextNotesStore.getState().remove(threadId, note.id)}
      >
        <X className="size-icon-row" />
      </button>
    </li>
  );
}

/**
 * A note's chip open for writing: where the passage came from, the passage, and the note. ⏎ keeps
 * it (⇧⏎ for a new line), Esc puts back what it said when opened, or drops a new note left empty.
 */
function NoteEditor({ threadId, note }: { threadId: ThreadId; note: TextNote }) {
  const [opened] = useState(note.note);
  const store = useTextNotesStore.getState;
  const close = () => store().setEditing(threadId, undefined);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      close();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (opened === "") store().remove(threadId, note.id);
      else store().setNote(threadId, note.id, opened);
      close();
    }
  };
  return (
    <li
      data-testid="text-note-editor"
      className="flex w-full min-w-0 flex-col gap-1.5 rounded-md border border-border bg-card/60 p-2 text-meta"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <MessageSquareQuote aria-hidden className="size-icon-row shrink-0 text-info" />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{sourceWords(note)}</span>
        <button
          type="button"
          aria-label="Remove this note"
          // Kept from blurring the note first, which would close the editor under the pointer.
          onPointerDown={(event) => event.preventDefault()}
          className="rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => store().remove(threadId, note.id)}
        >
          <X className="size-icon-row" />
        </button>
      </div>
      <blockquote className="line-clamp-2 rounded-sm bg-muted/60 px-2 py-1 whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
        {note.quote}
      </blockquote>
      <textarea
        autoFocus
        aria-label="Note for the agent"
        placeholder="What about it? Optional: it goes with your next message"
        rows={2}
        value={note.note}
        onChange={(event) => store().setNote(threadId, note.id, event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={close}
        className="block w-full resize-y rounded-md border border-input bg-transparent px-2 py-1 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
      />
      <span className="text-caption text-muted-foreground">
        ⏎ keeps the note · Esc {opened === "" ? "drops it" : "undoes the edit"}
      </span>
    </li>
  );
}
