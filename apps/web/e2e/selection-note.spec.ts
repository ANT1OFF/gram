import { expect, test, type Page } from "@playwright/test";

import { openPanelTab } from "./panel-tab";

const send = async (page: Page, text: string) => {
  const composer = page.getByRole("combobox", { name: "Message" });
  await composer.click();
  await composer.fill(text);
  await composer.press("Enter");
};

test("a passage selected in a reply goes to the agent as a note, with the next message", async ({
  page,
}) => {
  await page.goto("/t/t-deps");
  const reply = page
    .getByTestId("message-assistant")
    .getByText("All tests pass.", { exact: false });
  await reply.click({ clickCount: 3 });
  await page.getByTestId("selection-note").click();

  const note = page.getByRole("textbox", { name: "Note for the agent" });
  await expect(note).toBeFocused();
  await note.fill("Which test suites ran?");
  await note.press("Enter");
  const chip = page.getByTestId("text-note-chip");
  await expect(chip).toContainText("All tests pass.");

  await send(page, "Then push.");
  await expect(chip).toHaveCount(0);
  const sent = page.getByTestId("message-user").last();
  await expect(sent).toContainText("All tests pass.");
  await expect(sent).toContainText("Which test suites ran?");
  await expect(sent).toContainText("Then push.");
});

test("a passage of a file preview is noted from Files; Esc drops a new note", async ({ page }) => {
  await page.goto("/t/t-flaky");
  const panel = page.getByTestId("right-panel");
  await openPanelTab(panel, "Files");
  const tree = panel.getByTestId("files-tree-pane").getByRole("tree", { name: "Files" });
  await tree.getByRole("treeitem", { name: "src", exact: true }).click();
  await tree.getByRole("treeitem", { name: "retry.ts", exact: true }).click();
  const preview = panel.getByTestId("file-preview");
  await preview.getByText("export async function retry", { exact: false }).click({ clickCount: 3 });
  await page.getByTestId("selection-note").click();

  const note = page.getByRole("textbox", { name: "Note for the agent" });
  await expect(note).toBeFocused();
  await note.press("Escape");
  await expect(page.getByTestId("text-note-chip")).toHaveCount(0);
  await expect(page.getByTestId("text-note-editor")).toHaveCount(0);

  await preview.getByText("export async function retry", { exact: false }).click({ clickCount: 3 });
  await page.getByTestId("selection-note").click();
  await page.getByRole("textbox", { name: "Note for the agent" }).press("Enter");
  await expect(page.getByTestId("text-note-chip").getByRole("button").first()).toHaveAttribute(
    "title",
    /From src\/retry\.ts/,
  );
});
