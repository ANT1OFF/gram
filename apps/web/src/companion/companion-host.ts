import { createContext, useContext } from "react";

import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

/**
 * Where the companion runs: the desktop app's own companion window (`window`), floating over
 * Gram's page with the page still there and working underneath (`overlay`), or in place of the
 * page (`page`, its dedicated mode).
 */
export type CompanionHost = "window" | "overlay" | "page";

export const CompanionHostContext = createContext<CompanionHost>("page");

export const useCompanionHost = (): CompanionHost => useContext(CompanionHostContext);

/** The companion layer over the page, the one element it owns there. */
export const OVERLAY_SELECTOR = "[data-companion-overlay]";

/** Whether `target` is part of the companion floating over the page. */
export const inOverlay = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(OVERLAY_SELECTOR) !== null;

/**
 * Hands the keyboard back to what the person was in before the companion: the app they came from
 * in its own window. Over the page, the page takes it back as the companion closes (see
 * `companion-return`); in place of the page there is nothing else to return to.
 */
export function handBack(host: CompanionHost): void {
  if (host === "window") desktopCompanion()?.dismiss?.();
}

/**
 * Escape in the companion: Customize closes, then a sheet goes back to the chat, then the chat
 * closes and hands the keyboard back. Nothing is answered, sent or dropped on the way.
 */
export function stepBack(host: CompanionHost): void {
  const companion = useCompanion.getState();
  if (companion.customizing) companion.setCustomizing(false);
  else if (companion.sheet !== undefined) companion.showSheet(undefined);
  else if (companion.open && companion.side.tab === "activity" && !companion.side.minimised)
    companion.minimiseSide();
  else if (companion.open) {
    companion.setOpen(false);
    handBack(host);
  }
}
