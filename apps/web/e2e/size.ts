import type { Locator } from "@playwright/test";

/**
 * A length to a tenth of a pixel. The browser takes a size as the difference of two positions it
 * keeps as 32-bit floats, so a 44 px button can read as 43.99998; nobody sees that, and a control
 * that is really smaller still reads smaller.
 */
export const tenth = (length: number) => Math.round(length * 10) / 10;

/** A control's size as a person sees it, for holding it to the least it may be. */
export const sizeOf = async (control: Locator) => {
  const box = await control.boundingBox();
  if (box === null) throw new Error("The control has no size: it isn't on the page.");
  return { width: tenth(box.width), height: tenth(box.height) };
};
