/**
 * A hosted server's pane is a native view main draws over this page, so nothing of the page's own
 * shows over it. While anything of the page's that floats crosses the pane's box (the palette, the
 * Inbox, a menu, a dialog, a toast, the sidebar sliding out from its edge), the pane is hidden, and
 * the page's own surface shows beneath that overlay.
 */

/** What of this page floats over the main pane. */
export const PANE_OVERLAYS = [
  '[data-surface="overlay"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  "dialog[open]",
  '[data-testid="toast-dock"] > *',
  '[data-testid="nav-auto-hide"]',
  '[data-testid="nav-dock-sheet"]',
].join(", ");

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Two boxes share some area, and neither is empty. */
export const boxesMeet = (a: Box, b: Box): boolean =>
  a.left < a.right &&
  a.top < a.bottom &&
  b.left < b.right &&
  b.top < b.bottom &&
  a.left < b.right &&
  b.left < a.right &&
  a.top < b.bottom &&
  b.top < a.bottom;

/** Whether an overlay of `root`'s, outside `pane` itself, crosses `pane`'s box now. */
export const paneCovered = (root: ParentNode, pane: Element): boolean => {
  const box = pane.getBoundingClientRect();
  for (const overlay of root.querySelectorAll(PANE_OVERLAYS))
    if (!pane.contains(overlay) && boxesMeet(overlay.getBoundingClientRect(), box)) return true;
  return false;
};
