import { expect, test, type Page } from "@playwright/test";

const ask = async (page: Page, text: string) => {
  const field = page.getByRole("textbox", { name: "Ask the side chat" });
  await field.fill(text);
  await field.press("Enter");
};

test("a question is answered beside the thread, and its answer goes to the agent as a note", async ({
  page,
}) => {
  await page.goto("/t/t-flaky");
  await expect(page.getByRole("combobox", { name: "Message" })).toBeVisible();
  const asked = page.getByTestId("message-user");
  await expect(asked.first()).toBeVisible();
  const sent = await asked.count();
  await page.keyboard.press("ControlOrMeta+Alt+a");
  const side = page.getByTestId("side-chat");
  await expect(page.getByRole("textbox", { name: "Ask the side chat" })).toBeFocused();
  await expect(side).toContainText("Ask about this thread");

  await ask(page, "How does the retry back off?");
  await expect(side.getByTestId("side-chat-question")).toHaveText("How does the retry back off?");
  await expect(side.getByRole("button", { name: "Stop" })).toBeVisible();
  const answer = side.getByTestId("side-chat-answer");
  await expect(answer).toContainText("The thread is still working on the timer the test uses.");
  await expect(answer).toContainText("Read src/retry.test.ts and 2 more");
  await expect(asked).toHaveCount(sent);

  await answer.getByTestId("side-chat-add").click();
  const note = page.getByRole("textbox", { name: "Note for the agent" });
  await expect(note).toBeFocused();
  await note.fill("Do this.");
  await note.press("Enter");
  await expect(page.getByTestId("text-note-chip")).toContainText("You asked");

  await side.getByRole("button", { name: "Clear" }).click();
  await expect(answer).toHaveCount(0);
  await page.getByTestId("side-chat-toggle").click();
  await expect(side).toHaveCount(0);
});

test("a selected passage is asked about, and an answer can be stopped", async ({ page }) => {
  await page.goto("/t/t-deps");
  await page
    .getByTestId("message-assistant")
    .getByText("All tests pass.", { exact: false })
    .click({ clickCount: 3 });
  await page.getByTestId("selection-ask").click();
  const side = page.getByTestId("side-chat");
  await expect(side.getByTestId("side-chat-about")).toContainText("All tests pass.");
  await expect(page.getByRole("textbox", { name: "Ask the side chat" })).toBeFocused();

  await ask(page, "Which ones? /wait");
  await expect(side.getByTestId("side-chat-question")).toContainText("All tests pass.");
  await expect(side.getByTestId("side-chat-about")).toHaveCount(0);
  await side.getByRole("button", { name: "Stop" }).click();
  await expect(side.getByTestId("side-chat-answer")).toContainText("Stopped");
  await expect(side.getByRole("button", { name: "Ask", exact: true })).toBeVisible();
});

test("covers a phone's chat, and adding an answer goes back to it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/t/t-flaky");
  await page.getByTestId("phone-panel-files").click();
  await page.getByTestId("panel-more").click();
  await page.getByRole("menuitem", { name: "Side chat" }).click();
  await expect(page.getByRole("heading", { name: "Side chat" })).toBeVisible();
  await ask(page, "How does the retry back off?");
  await page.getByTestId("side-chat-add").click();
  await expect(page.getByTestId("side-chat")).toBeHidden();
  await expect(page.getByTestId("text-note-editor")).toBeVisible();
});

test('a narrow bar has it in its "…", and the panel\'s More lists it once it has begun', async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 720 });
  await page.goto("/t/t-flaky");
  const bar = page.getByTestId("shell-titlebar");
  await expect(bar).toHaveAttribute("data-fold", /[234]/);
  await expect(bar.getByTestId("side-chat-toggle")).toBeHidden();
  await bar.getByTestId("titlebar-overflow").click();
  await page.getByTestId("folded-side-chat").click();
  await expect(page.getByTestId("side-chat")).toBeVisible();

  await page.setViewportSize({ width: 1200, height: 900 });
  const more = page.getByTestId("panel-more");
  const files = page.getByRole("tab", { name: "Files", exact: true });
  await files.click();
  await more.click();
  await expect(page.getByTestId("panel-more-menu")).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Side chat" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+Alt+a");
  await ask(page, "How does the retry back off?");
  await expect(page.getByTestId("side-chat-add")).toBeVisible();
  await files.click();
  await more.click();
  await page.getByRole("menuitem", { name: "Side chat" }).click();
  await expect(page.getByTestId("side-chat-answer")).toBeVisible();
});
