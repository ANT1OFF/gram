import { expect, test, type Page } from "@playwright/test";

import { withActivity } from "./activity";

import { MENU_CAP } from "../src/palette/menu-caps";
import { seedTheme } from "./seed-theme";
import { pressFirstWorkspaceKey } from "./thread-row";

test.beforeEach(({ page }) => withActivity(page));

// The One thread proof: on one workspace with live cards, asks and done workers,
// the orchestrator's home stays under 150 words, no menu on it goes over 7 items, an ask takes one
// key, and a worker opens in two steps or fewer. Mock state lives in memory, so every step after
// the seed stays inside the app.

/** Past the stack's settle time (`SETTLE_MS`), so a key isn't taken for a slip. */
const SETTLED_MS = 400;
const HOME_WORDS = 150;

const start = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/t/t-flaky");
  await page.getByLabel("Message", { exact: true }).waitFor();
  const made = await page.evaluate(() => window.gramMock!.simulateOneThread());
  // The way home: the workspace's ⌘1.
  await pressFirstWorkspaceKey(page);
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
  await expect(page.locator(`[data-thread-view="${made.orchestratorThreadId}"]`)).toBeVisible();
  await expect(page.getByTestId("feature-card").first()).toBeVisible();
  return made;
};

/** Focus on nothing, and past the settle time, on the clock the test installed before `start`. */
const settle = async (page: Page) => {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.clock.runFor(SETTLED_MS);
};

/**
 * The words a reader sees in `selector`'s box: visible text inside the window, marks not counted,
 * nor anything inside `except`.
 */
const visibleWords = (page: Page, selector: string, except?: string) =>
  page.evaluate(
    ([root, skip]) => {
      const box = document.querySelector(root);
      if (box === null) return -1;
      const words: string[] = [];
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const element = node.parentElement!;
        if (element.closest("[aria-hidden=true], [inert]")) continue;
        if (skip !== undefined && element.closest(skip)) continue;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        if (rect.width < 2 || rect.height < 2 || style.visibility === "hidden") continue;
        if (
          rect.bottom <= 0 ||
          rect.top >= innerHeight ||
          rect.right <= 0 ||
          rect.left >= innerWidth
        )
          continue;
        words.push(...(node.textContent ?? "").split(/\s+/));
      }
      return words.filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
    },
    [selector, except] as const,
  );

/** How much of the workspace needs you, as its sidebar line's badge counts it. */
const askCount = async (page: Page) =>
  Number(
    await page
      .locator('[data-testid="overview-workspace"][data-current]')
      .getAttribute("data-asks"),
  );

test("the orchestrator's home stays under 150 words", async ({ page }) => {
  await page.clock.install();
  await start(page);
  await settle(page);
  // Home is the orchestrator's pane: its live cards, events, its status header and the composer. The
  // title bar, a side panel the user keeps open and the overview sidebar down the window's left,
  // which the user can hide, are the window's, not the home's: the overview's words are the
  // workspaces, its workers' titles and the cards' now lines, held to their own limit below. Its
  // two digests, back to back, are one quiet line, collapsed, inside the budget.
  const digests = page.getByTestId("digest-line");
  await expect(digests).toHaveCount(1);
  await expect(digests.getByTestId("digest-line-toggle")).toHaveAccessibleName(/^2 digests, /);
  await expect(digests.getByTestId("digest-line-toggle")).toHaveAttribute("aria-expanded", "false");
  const words = await visibleWords(page, "[data-pane-root]", '[data-testid="overview-sidebar"]');
  expect(words).toBeGreaterThan(40);
  expect(words).toBeLessThan(HOME_WORDS);
  // The overview: at most four words of now line a worker. An ask says its question after
  // "Asks you", the same words as the pane's row, cut to the sidebar's one line.
  await expect(page.getByTestId("overview-sidebar")).toBeVisible();
  const nows = await page.getByTestId("overview-worker-now").allTextContents();
  expect(nows.length).toBeGreaterThan(0);
  for (const now of nows.filter((each) => !each.startsWith("Asks you: "))) {
    expect(now.trim().split(/\s+/).length, now).toBeLessThanOrEqual(4);
  }
  for (const line of await page.getByTestId("overview-worker-line").all()) {
    expect(await line.evaluate((each) => each.scrollHeight <= each.clientHeight + 1)).toBe(true);
  }
});

test("no menu on the home goes over 7 items", async ({ page }) => {
  await start(page);
  const triggers = page.locator('[aria-haspopup="menu"]:visible');
  const count = await triggers.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const trigger = triggers.nth(i);
    const name = (await trigger.getAttribute("aria-label")) ?? (await trigger.textContent());
    await trigger.click();
    const menu = page.getByRole("menu").last();
    await expect(menu, `${name}'s menu`).toBeVisible();
    const items = await menu.getByRole("menuitem").allTextContents();
    // At most seven before a final More…, which opens ⌘K on the rest.
    const shown = items.filter((item) => item.trim() !== "More…");
    expect(shown.length, `${name}: ${items.join(", ")}`).toBeLessThanOrEqual(MENU_CAP);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
});

test("an ask takes one pick and one send: a number, then ⌘⏎", async ({ page }) => {
  // The settle time runs on the installed clock, so passing it takes no real time.
  await page.clock.install();
  await start(page);
  const before = await askCount(page);
  expect(before).toBeGreaterThan(1);
  // One step to the Inbox, from the sidebar's pill, open on the workspace's newest ask.
  await page.getByTestId("overview-needs-you").click();
  await expect(page.getByTestId("inbox")).toBeVisible();
  await page.clock.runFor(SETTLED_MS);
  // One rule on every surface: a number picks, ⌘⏎ sends it.
  await page.keyboard.press("1");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(() => askCount(page)).toBe(before - 1);
});

test("a feature-card worker opens in two steps or fewer", async ({ page }) => {
  await seedTheme(page, { palette: "neutral-dark", mode: "dark", motion: "off" });
  const made = await start(page);
  const link = page.getByTestId("feature-card").getByTestId("worker-link").first();
  const href = await link.getAttribute("href");
  // One: beside the chat, to read and steer. Two: its own view.
  await link.click();
  const beside = page.getByTestId("beside-dock");
  await expect(beside).toBeVisible();
  await beside.getByTestId("beside-open").click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
});

// Each worker is an independent two-click journey. The former single case navigated through
// every worker under one 30 s budget (timing out at visit 16 on CI). Keep every visit, split
// across bounded cases, and capture ids before navigation so a reordered list cannot skip one.
const WORKER_GROUPS = 4;
for (let group = 0; group < WORKER_GROUPS; group++) {
  test(`the title bar opens every worker in a few steps, group ${group + 1}/${WORKER_GROUPS}`, async ({
    page,
  }) => {
    await seedTheme(page, { palette: "neutral-dark", mode: "dark", motion: "off" });
    await page.clock.setFixedTime(new Date("2026-06-15T12:00:00Z"));
    const made = await start(page);
    // Workers, in words with how many are on now, in the title bar's "…".
    const more = page.getByTestId("shell-titlebar").getByTestId("titlebar-overflow");
    const button = page.getByTestId("folded-workers");
    const openWorkers = async () => {
      await more.click();
      await button.click();
    };
    await more.click();
    await expect(button).toHaveText(/^Workers\d+ now/);
    await button.click();
    const list = page.getByTestId("workers-panel");
    await expect(list).toBeVisible();
    const ids = await page.evaluate(async (workspaceId) => {
      const mock = window.gramMock!;
      const [ledger, finished] = await Promise.all([
        mock.orchestratorLedger(workspaceId),
        mock.finishedWorkers(workspaceId),
      ]);
      return [
        ...new Set([
          ...ledger.features.flatMap((feature) => feature.workers.map((worker) => worker.threadId)),
          ...finished.map((worker) => worker.threadId),
        ]),
      ].toSorted();
    }, made.workspaceId);
    expect(ids.length).toBeGreaterThan(3);
    // The popups can mount before their queries have hydrated. Wait for the entire fixture's
    // inventory, rather than partitioning a transient subset of rows on a loaded renderer: the
    // Workers tab has the workers it shows, History's Workers chip the finished ones, and between
    // them every one.
    const history = page.getByTestId("history");
    const rowIds = (surface: typeof list, selector: string) =>
      surface
        .locator(selector)
        .evaluateAll((rows) =>
          rows
            .filter((row) => row.closest("[hidden]") === null)
            .map((row) => row.getAttribute("data-thread-id")!),
        );
    const LIST_ROW = '[data-testid="workers-panel-row"]';
    await expect(list.locator(LIST_ROW).first()).toBeVisible();
    const live = await rowIds(list, LIST_ROW);
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    await history.getByRole("radio", { name: "Workers" }).click();
    // History stays open while its pages come in; only its rows are read each time.
    await expect
      .poll(async () =>
        [...new Set([...live, ...(await rowIds(history, '[role="option"]'))])].toSorted(),
      )
      .toEqual(ids);
    await page.keyboard.press("Escape");
    await expect(history).toBeHidden();
    const selected = ids.filter((_, index) => index % WORKER_GROUPS === group);
    expect(selected.length).toBeGreaterThan(0);
    await test.info().attach("workers-visited", {
      body: JSON.stringify({ all: ids, selected }),
      contentType: "application/json",
    });
    for (const id of selected) {
      // In the Workers tab: Workers in the title bar's "…", then the worker with ⌘ for the main
      // view. Else History. A few steps either way.
      if (live.includes(id)) {
        await openWorkers();
        await list
          .locator(`${LIST_ROW}[data-thread-id="${id}"]`)
          .click({ modifiers: ["ControlOrMeta"] });
      } else {
        await page.keyboard.press("ControlOrMeta+Shift+KeyH");
        await history
          .getByRole("option")
          .and(history.locator(`[data-thread-id="${id}"]`))
          .click();
        await expect(history).toBeHidden();
      }
      await expect(page).toHaveURL(new RegExp(`/t/${id}$`));
      await page.keyboard.press("ControlOrMeta+1");
      await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
    }
  });
}
