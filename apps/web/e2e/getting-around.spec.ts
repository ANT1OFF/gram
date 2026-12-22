import { expect, test, type Page } from "@playwright/test";
import { openThreadMenu } from "./more-menu";

import { openOrchestrator, threadRow } from "./thread-row";

// Getting around: Esc from a worker to its orchestrator,
// ⌘[ and ⌘] through the window's history, and the Inbox's keys right after opening it. Mock
// state lives in the page, so every step navigates inside the app rather than reloading.

const url = (threadId: string) => new RegExp(`/t/${threadId}$`);

/**
 * The workers scenario, opened on one worker from ⌘J's Workers tab, its orchestrator one step
 * before.
 */
const openWorker = async (page: Page) => {
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateWorkers());
  await openOrchestrator(page, made.orchestratorThreadId);
  await page.keyboard.press("ControlOrMeta+KeyJ");
  const list = page.getByTestId("workers-panel");
  await expect(list).toBeVisible();
  await list
    .locator(`[data-testid="workers-panel-row"][data-thread-id="${made.asking}"]`)
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(page).toHaveURL(url(made.asking));
  await expect(page.getByTestId("worker-crumbs")).toBeVisible();
  return made;
};

/** Focus on nothing that types, as after a click on the transcript. */
const blur = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

const composer = (page: Page) => page.locator('[data-pane-root] textarea[aria-label="Message"]');

test("Esc goes back from a worker to its orchestrator, and ⌘[ ⌘] walk the history", async ({
  page,
}) => {
  const made = await openWorker(page);
  await blur(page);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(url(made.orchestratorThreadId));
  // The orchestrator is home: Esc there goes nowhere.
  await blur(page);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(url(made.orchestratorThreadId));

  await page.keyboard.press("ControlOrMeta+BracketLeft");
  await expect(page).toHaveURL(url(made.asking));
  await page.keyboard.press("ControlOrMeta+BracketRight");
  await expect(page).toHaveURL(url(made.orchestratorThreadId));
  await page.keyboard.press("ControlOrMeta+BracketLeft");
  await expect(page).toHaveURL(url(made.asking));
});

test("Esc on a worker never takes a menu's, a field's or an approval's Esc", async ({ page }) => {
  const made = await openWorker(page);

  // An open menu closes, and that is all.
  const menu = await openThreadMenu(page);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(page).toHaveURL(url(made.asking));

  // The composer keeps Esc, with a draft or without one.
  await composer(page).focus();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(url(made.asking));
  await composer(page).fill("half a thought");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(url(made.asking));
  await expect(composer(page)).toHaveValue("half a thought");

  // ⌘[ in a field is the field's too.
  await page.keyboard.press("ControlOrMeta+BracketLeft");
  await expect(page).toHaveURL(url(made.asking));
});

test("a worker with an approval waiting: Esc goes back and leaves it waiting, 3 denies it", async ({
  page,
}) => {
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateAsks());
  const pusher = made.pushers[0];
  // The pusher's row is under its workspace, which opens on its orchestrator.
  await openOrchestrator(page, made.orchestratorThreadId);
  await threadRow(page, pusher).click();
  await expect(page).toHaveURL(url(pusher));
  const card = page.getByTestId("approval-card");
  await expect(card).toBeVisible();
  const request = await card.getAttribute("data-request-id");
  // Esc is the worker's way back, never an answer: the approval still waits on it.
  await blur(page);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(url(made.orchestratorThreadId));
  await threadRow(page, pusher).click();
  await expect(page).toHaveURL(url(pusher));
  await expect(
    page.locator(`[data-testid="approval-card"][data-request-id="${request}"]`),
  ).toBeVisible();
  // Its own key, 3, denies it.
  await blur(page);
  await page.keyboard.press("3");
  await expect(
    page.locator(`[data-testid="approval-card"][data-request-id="${request}"]`),
  ).toBeHidden();
  await expect(page).toHaveURL(url(pusher));
});

/** The asks scenario on its orchestrator, in Chat. */
const openAsks = async (page: Page) => {
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateAsks());
  await openOrchestrator(page, made.orchestratorThreadId);
  return made;
};

/** ⌘⇧I opens the Inbox and j moves in it at once: neither is an answer, so nothing holds them. */
const arrowSteps = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+Shift+I");
  const detail = page.getByTestId("inbox-detail");
  await expect(detail).toBeVisible();
  const first = await detail.getAttribute("data-key");
  await page.keyboard.press("j");
  await expect(detail).not.toHaveAttribute("data-key", first!);
};

test("Keys reach the Inbox from the Work list and from the composer", async ({ page }) => {
  await openAsks(page);
  await page.keyboard.press("ControlOrMeta+j");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid")))
    .toBe("workers-panel-row");
  await arrowSteps(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("inbox")).toBeHidden();
  await composer(page).focus();
  await arrowSteps(page);
});

test("the Work list's keys never act on a field being typed in", async ({ page }) => {
  await openAsks(page);
  await page.getByTestId("overview-needs-you").click();
  await page.getByTestId("inbox-item").filter({ hasText: "registry page" }).click();
  const reply = page.getByTestId("inbox-detail").getByTestId("ask-reply-input");
  await reply.fill("No packages yet");
  await page.keyboard.type(", thanks");
  await expect(reply).toHaveValue("No packages yet, thanks");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await composer(page).fill("");
  await page.keyboard.type("jars");
  await expect(composer(page)).toHaveValue("jars");
  await expect(page.getByTestId("ship-sheet")).toHaveCount(0);
});
