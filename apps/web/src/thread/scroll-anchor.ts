/** Where the transcript stood to go back to: Esc in find, or a change of what it shows. */
export interface ScrollAnchor {
  /** The first row in view, and how far its top sat below the view's. */
  readonly messageId: string | undefined;
  readonly top: number;
  /** It was at the bottom, following what arrives. */
  readonly atEnd: boolean;
}

/** The transcript's scroller's place now, as `ScrollAnchor` says it. */
export function scrollAnchor(scroller: HTMLElement | null | undefined): ScrollAnchor | undefined {
  if (!scroller) return undefined;
  const view = scroller.getBoundingClientRect();
  const atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
  const rows = [...scroller.querySelectorAll<HTMLElement>("[data-message-id]")]
    .map((row) => ({ row, box: row.getBoundingClientRect() }))
    .filter(({ box }) => box.bottom > view.top)
    .toSorted((a, b) => a.box.top - b.box.top);
  const first = rows[0];
  return {
    messageId: first?.row.dataset.messageId,
    top: first === undefined ? 0 : first.box.top - view.top,
    atEnd,
  };
}
