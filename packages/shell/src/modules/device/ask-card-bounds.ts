import type { PaneRect } from "./site-pane-bounds.ts";

/**
 * Where the ask's card goes in the app's window: above the prompt box and as wide, where the page
 * says that is, but always whole, inside the window and no smaller than an ask can be read in. The
 * page's word only moves it within that; one that leaves too little room is ignored.
 */

export const ASK_CARD_LEAST = { width: 380, height: 220 };
const WIDEST = 880;
const UNDOCKED = 720;
const GAP = 8;
const SIDE = 12;
const TITLE_BAR = 44;

const above = (bottom: number) => bottom - TITLE_BAR;

/** Whether a card `wanted` tall fits whole above the prompt box. One that doesn't goes over it. */
export const fitsAbove = (prompt: PaneRect, wanted: number): boolean =>
  above(prompt.y - GAP) >= Math.max(ASK_CARD_LEAST.height, wanted);

/** The card's bounds, or undefined where the window has no room for one. */
export const askCardBounds = (
  content: { readonly width: number; readonly height: number },
  prompt: PaneRect | undefined,
  wanted: number,
): PaneRect | undefined => {
  const roomWide = content.width - 2 * SIDE;
  const lowest = content.height - SIDE;
  if (roomWide < ASK_CARD_LEAST.width || above(lowest) < ASK_CARD_LEAST.height) return undefined;
  const docked = prompt !== undefined && fitsAbove(prompt, 0) ? prompt : undefined;
  const bottom = docked === undefined ? lowest : Math.min(lowest, docked.y - GAP);
  const width = Math.min(
    roomWide,
    WIDEST,
    Math.max(ASK_CARD_LEAST.width, docked?.width ?? UNDOCKED),
  );
  const middle = docked === undefined ? content.width / 2 : docked.x + docked.width / 2;
  const x = Math.min(Math.max(SIDE, middle - width / 2), content.width - SIDE - width);
  const height = Math.min(above(bottom), Math.max(96, Math.ceil(wanted)));
  return {
    x: Math.round(x),
    y: Math.round(bottom - height),
    width: Math.round(width),
    height: Math.round(height),
  };
};
