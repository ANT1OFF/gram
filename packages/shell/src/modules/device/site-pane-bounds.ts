import { fieldsOf } from "@gram/contracts";

/**
 * Where a hosted site's pane goes in the main window, from what the app's page says: its own
 * pane's box in CSS pixels, at the page's zoom. Main takes no more than a box of four finite
 * numbers, scales it to the window's points and holds it inside the window's content, so a page
 * can't lay the view over anything outside the window, or nowhere at all.
 */

export interface PaneRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const numberIn = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** The view's bounds in the window's content, or undefined when the box is malformed or empty. */
export const paneBoundsOf = (
  box: unknown,
  zoom: number,
  content: { readonly width: number; readonly height: number },
): PaneRect | undefined => {
  const fields = fieldsOf(box);
  const scale = numberIn(zoom) !== undefined && zoom > 0 ? zoom : 1;
  const [left, top, wide, tall] = ["x", "y", "width", "height"].map((name) =>
    numberIn(fields.get(name)),
  );
  if (left === undefined || top === undefined || wide === undefined || tall === undefined)
    return undefined;
  const x0 = Math.max(0, Math.round(left * scale));
  const y0 = Math.max(0, Math.round(top * scale));
  const x1 = Math.min(content.width, Math.round((left + wide) * scale));
  const y1 = Math.min(content.height, Math.round((top + tall) * scale));
  return x1 - x0 < 1 || y1 - y0 < 1 ? undefined : { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
};
