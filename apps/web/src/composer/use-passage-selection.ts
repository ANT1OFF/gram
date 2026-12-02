import { useState, type RefObject } from "react";

import { listen, useSubscription } from "@/lib/effects";

/** Text selected inside a view, and where it sits on screen. */
export interface SelectedPassage {
  readonly text: string;
  /** The box of the selection's last line in the viewport, for what is placed beside it. */
  readonly rect: () => DOMRect;
}

/** The part of `node` that `range` selects, as a range of its own. */
const selectedPart = (range: Range, node: Text): Range => {
  const part = document.createRange();
  part.setStart(node, node === range.startContainer ? range.startOffset : 0);
  part.setEnd(node, node === range.endContainer ? range.endOffset : node.length);
  return part;
};

/**
 * The box of the selection's last line of text: where the selection ends, and so where what is
 * offered beside it reads as about it. A triple-click selects up to the start of the next block,
 * so the range's own end can sit in a table below the passage; only text it selects counts.
 */
const lastLine = (range: Range): DOMRect => {
  const root = range.commonAncestorContainer;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let last: Range | undefined;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Text) || !range.intersectsNode(node)) continue;
    const part = selectedPart(range, node);
    if (part.toString().trim() !== "") last = part;
  }
  const line = last ?? range;
  return (
    [...line.getClientRects()].findLast((box) => box.width > 0 && box.height > 0) ??
    line.getBoundingClientRect()
  );
};

/**
 * The passage selected now inside `container`, or `undefined` for none or one reaching outside it,
 * or outside one element matching `within` when that is given (one reply of a transcript).
 */
export function passageIn(
  container: HTMLElement | null,
  within?: string | undefined,
): SelectedPassage | undefined {
  const selection = document.getSelection();
  if (container === null || selection === null || selection.isCollapsed) return undefined;
  if (selection.rangeCount === 0) return undefined;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  if (!container.contains(common)) return undefined;
  if (within !== undefined) {
    const element = common instanceof Element ? common : common.parentElement;
    if (!element?.closest(within) || !container.contains(element.closest(within))) return undefined;
  }
  const text = selection.toString();
  if (text.trim() === "") return undefined;
  return { text, rect: () => lastLine(range) };
}

/**
 * The passage the user has selected in `container` (and `within`), once they let go of the pointer or the keys
 * that made it; `undefined` again as soon as the selection collapses or leaves the container.
 * `clear` forgets it, for when what it offered has been taken.
 */
export function usePassageSelection(
  container: RefObject<HTMLElement | null>,
  within?: string | undefined,
) {
  const [passage, setPassage] = useState<SelectedPassage>();
  useSubscription(() => {
    const settle = () => setPassage(passageIn(container.current, within));
    const cleanups = [
      listen(document, "pointerup", settle),
      listen(document, "keyup", settle),
      listen(document, "selectionchange", () => {
        if (passageIn(container.current, within) === undefined) setPassage(undefined);
      }),
      // What is placed beside the passage follows it as the view scrolls.
      listen(
        document,
        "scroll",
        () => setPassage((now) => now && passageIn(container.current, within)),
        {
          capture: true,
          passive: true,
        },
      ),
    ];
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [container, within]);
  return { passage, clear: () => setPassage(undefined) };
}
