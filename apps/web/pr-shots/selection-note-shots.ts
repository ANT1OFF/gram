import { expect, type Page } from "@playwright/test";

import type { Shot } from "./shots";

// A passage of an agent's reply noted for the agent: the pill beside the selection, then the
// note open in the composer's chip row beside a diff comment's place.

const selectReply = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/t/t-deps");
  await page
    .getByTestId("message-assistant")
    .getByText("All tests pass.", { exact: false })
    .click({ clickCount: 3 });
  await expect(page.getByTestId("selection-note")).toBeVisible();
};

export const SELECTION_NOTE_SHOTS: readonly Shot[] = [
  {
    name: "selection-note-pill",
    title: "A passage of the agent's reply selected: Note for the agent beside it (new)",
    open: selectReply,
  },
  {
    name: "selection-note-editor",
    title:
      "Note for the agent taken: the passage in the composer's chip row, open for its note (new)",
    open: async (page) => {
      await selectReply(page);
      await page.getByTestId("selection-note").click();
      const note = page.getByRole("textbox", { name: "Note for the agent" });
      await note.fill("Which suites ran: unit only, or e2e too?");
    },
    element: (page) => page.locator('[data-surface="composer"]'),
  },
  {
    name: "selection-note-chip",
    title:
      "The note kept: a chip with the passage, the note on hover, sent with the next message (new)",
    open: async (page) => {
      await selectReply(page);
      await page.getByTestId("selection-note").click();
      const note = page.getByRole("textbox", { name: "Note for the agent" });
      await note.fill("Which suites ran: unit only, or e2e too?");
      await note.press("Enter");
      await page.getByRole("combobox", { name: "Message" }).fill("Then open the PR.");
      await expect(page.getByTestId("text-note-chip")).toBeVisible();
    },
    element: (page) => page.locator('[data-surface="composer"]'),
  },
];
