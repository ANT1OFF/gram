import type { ThreadId } from "@gram/contracts";
import { useRef, useState, type DragEvent, type RefObject } from "react";

import { nextFrame } from "@/stores/frame-batch";

import { typeIntoField } from "./ghost";
import { draggedPathOf, mentionOfPath, placeMention, takesDrag } from "./path-drag";

/**
 * The composer as a drop target. Files from the desktop attach as uploads; a file or folder dragged
 * from this thread's Files or diff becomes the mention `@` would write, at the caret. A row of
 * another thread's is refused with a hint, as its path means nothing here.
 */
export function useComposerDrop({
  threadId,
  root,
  field,
  attach,
  setText,
  hint,
}: {
  threadId: ThreadId;
  /** The thread's checkout, which mentions are relative to. */
  root: string | undefined;
  field: RefObject<HTMLTextAreaElement | null>;
  attach: (files: FileList) => unknown;
  setText: (value: string) => void;
  hint: (message: string) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  const mention = (text: string) => {
    const textarea = field.current;
    if (textarea === null) return;
    const { selectionStart: start, selectionEnd: end, value } = textarea;
    const placed = placeMention(value, start, end, text);
    textarea.focus();
    textarea.setSelectionRange(start, end);
    // Typed in, so undo takes it back; set directly where the browser can't type.
    if (!typeIntoField(textarea, placed.insert)) {
      setText(placed.text);
      nextFrame(() => textarea.setSelectionRange(placed.caret, placed.caret));
    }
  };

  return {
    props: {
      "data-dragging": dragging ? "true" : undefined,
      onDragOver: (event: DragEvent<HTMLElement>) => event.preventDefault(),
      onDragEnter: (event: DragEvent<HTMLElement>) => {
        if (!takesDrag(event.dataTransfer)) return;
        depth.current += 1;
        setDragging(true);
      },
      onDragLeave: () => {
        if (depth.current === 0) return;
        depth.current -= 1;
        if (depth.current === 0) setDragging(false);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        const dragged = draggedPathOf(event.dataTransfer);
        if (dragged === undefined) {
          attach(event.dataTransfer.files);
        } else if (dragged.threadId !== threadId) {
          hint("That file is in another thread's folder. Drag it from this thread's Files.");
        } else {
          mention(mentionOfPath(dragged.path, dragged.kind, root));
        }
      },
    },
  };
}
