import { expect, type Page } from "@playwright/test";

import { openBoardSidebar } from "./board";
import type { Shot } from "./shots";

// ⌘K with typed words: what it offers after its matches, and on a miss.

const typeInPalette = async (page: Page, words: string) => {
  await openBoardSidebar(page);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("option").first().waitFor();
  await palette.getByRole("combobox").fill(words);
  // The message search has settled once its "Searching messages…" line is gone.
  await expect(palette.getByText("Searching messages…")).toHaveCount(0);
};

export const PALETTE_NEXT_SHOTS: readonly Shot[] = [
  {
    name: "palette-miss",
    title: "⌘K on words nothing matches: New task with them as its draft",
    open: (page) => typeInPalette(page, "zebra crossing"),
    element: (page) => page.getByTestId("command-palette"),
  },
  {
    name: "palette-typed-next",
    title: "⌘K on words that match: New task ends the list",
    open: (page) => typeInPalette(page, "readme"),
    element: (page) => page.getByTestId("command-palette"),
  },
];
