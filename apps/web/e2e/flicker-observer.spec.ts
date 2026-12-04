import { expect, test, type Page } from "@playwright/test";

import { installFlickerObserver } from "./flicker-observer";
import { frames } from "./settled";

// The recorder itself, on a page of its own: what it counts as one element coming back.

const card = (id: string) =>
  `<div data-testid="tool-card" data-tool-call-id="${id}"><svg data-testid="status-mark"></svg></div>`;

const start = async (page: Page, html: string) => {
  await page.setContent(`<main id="feed">${html}</main>`);
  await page.evaluate(installFlickerObserver, {});
  await frames(page, 2);
};

test("one tool card's mark going and another card's coming is no flicker", async ({ page }) => {
  await start(page, card("call-1"));
  await page.evaluate(() => document.querySelector('[data-tool-call-id="call-1"]')!.remove());
  await frames(page, 3);
  await page.evaluate(
    (html) => document.querySelector("#feed")!.insertAdjacentHTML("beforeend", html),
    card("call-2"),
  );
  await frames(page, 3);
  expect(await page.evaluate(() => window.gramFlicker!.last)).toEqual([]);
});

test("a card's own mark gone for frames and back is still a flicker", async ({ page }) => {
  await start(page, card("call-1"));
  await page.evaluate(() => document.querySelector('[data-testid="status-mark"]')!.remove());
  await frames(page, 3);
  await page.evaluate(() =>
    document
      .querySelector('[data-tool-call-id="call-1"]')!
      .insertAdjacentHTML("beforeend", '<svg data-testid="status-mark"></svg>'),
  );
  await frames(page, 3);
  const last = await page.evaluate(() => window.gramFlicker!.last);
  expect(last.map((each) => each.kind)).toEqual(["reappeared"]);
});
