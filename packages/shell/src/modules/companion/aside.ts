import type { Box } from "./geometry.ts";
import type { ActiveWindow } from "./surroundings.ts";

/** How far a point is from a box, 0 inside it. */
export function distanceTo(point: { readonly x: number; readonly y: number }, box: Box): number {
  const dx = Math.max(box.x - point.x, 0, point.x - (box.x + box.width));
  const dy = Math.max(box.y - point.y, 0, point.y - (box.y + box.height));
  return Math.hypot(dx, dy);
}

export const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const fits = (box: Box, area: Box): boolean =>
  box.x >= area.x &&
  box.y >= area.y &&
  box.x + box.width <= area.x + area.width &&
  box.y + box.height <= area.y + area.height;

/**
 * Where the icon at `icon` goes when a window lands on it: the nearest place just beside the
 * window, above, below, left or right, that is still inside `area`. `undefined` when the window
 * doesn't cover it or nowhere beside it fits.
 */
export function stepAside(icon: Box, obstacle: Box, area: Box, gap = 8): Box | undefined {
  if (!overlaps(icon, obstacle)) return undefined;
  const candidates: Box[] = [
    { ...icon, y: obstacle.y - icon.height - gap },
    { ...icon, y: obstacle.y + obstacle.height + gap },
    { ...icon, x: obstacle.x - icon.width - gap },
    { ...icon, x: obstacle.x + obstacle.width + gap },
  ];
  const moved = (box: Box) => Math.abs(box.x - icon.x) + Math.abs(box.y - icon.y);
  return candidates
    .filter((box) => fits(box, area) && !overlaps(box, obstacle))
    .toSorted((a, b) => moved(a) - moved(b))[0];
}

const sameBox = (a: Box, b: Box): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * A floating window was dropped when it moved and then held still for a sample.
 * Maximizing and restoring also change its box. Forget the old geometry across
 * either screen mode so a restore can't send the companion to the edge.
 */
export function trackWindowDrop() {
  let previous: ActiveWindow | undefined;
  let moved = false;
  return (active: ActiveWindow | undefined): ActiveWindow | undefined => {
    const before = previous;
    previous = active?.floating && !active.maximized && !active.fullscreen ? active : undefined;
    if (previous === undefined || before?.address !== previous.address) {
      moved = false;
      return undefined;
    }
    if (!sameBox(previous.box, before.box)) {
      moved = true;
      return undefined;
    }
    if (!moved) return undefined;
    moved = false;
    return previous;
  };
}
