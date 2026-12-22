import { expect, test, type Page } from "@playwright/test";

import { startHarness, type Harness } from "./harness";

// A side chat through the real server: answered while the thread runs a command, kept over a
// reload, and gone once cleared. The fake agent echoes the prompt it was sent.
let h: Harness;
let page: Page;

test.beforeAll(async ({ browser }) => {
  h = await startHarness({ env: { GRAM_GIT_SWEEP_MS: "3600000" } });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await h.open(page, "/new");
  await page.getByRole("combobox", { name: "Project path" }).fill(h.repo);
  await expect(page.getByTestId("folder-status")).toBeVisible();
  await page.getByRole("combobox", { name: "First prompt" }).fill("hello");
  await page.getByRole("button", { name: "Start chat" }).click();
  await expect(page.getByText("echo: hello")).toBeVisible();
});

test.afterAll(async () => {
  await page?.close();
  await h?.stop();
});

test("answers, keeps the answer over a reload, and is stopped apart from the thread", async () => {
  test.setTimeout(90_000);
  await page.getByTestId("side-chat-toggle").click();
  const side = page.getByTestId("side-chat");
  const field = page.getByRole("textbox", { name: "Ask the side chat" });
  const answer = side.getByTestId("side-chat-answer");
  const asks = side.getByRole("button", { name: "Ask", exact: true });
  await field.fill("What did it say?");
  await field.press("Enter");
  await expect(answer).toContainText("What did it say?");
  await expect(asks).toBeVisible();
  await expect(page.getByTestId("message-user")).toHaveCount(1);
  await page.reload();
  await expect(answer).toContainText("What did it say?");

  // The fake runs the command it is told of, so the side chat's session runs one of its own.
  const composer = page.getByRole("combobox", { name: "Message" });
  await composer.click();
  await page.keyboard.type("/command{2000}");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-user")).toHaveCount(2);
  const running = page.getByTestId("stop-ring");
  await expect(running).toBeVisible();
  await field.fill("What is it running?");
  await field.press("Enter");
  await side.getByRole("button", { name: "Stop" }).click();
  await expect(answer.last()).toContainText("Stopped");
  await expect(running).toBeVisible();

  await side.getByRole("button", { name: "Clear" }).click();
  await expect(answer).toHaveCount(0);
  await page.reload();
  await expect(field).toBeVisible();
  await expect(answer).toHaveCount(0);
});
