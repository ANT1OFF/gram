import { expect, test, type Page } from "@playwright/test";

import { installFlickerObserver } from "./flicker-observer";
import { frames } from "./settled";

// An orchestrator's workspace while a lot goes on: six workers whose turns end and start again a
// few frames apart, and a connection that drops and comes back. Watched by the flicker observer
// (e2e/flicker-observer.ts), and by where each frame has the workers: rows that change places or
// height with every short rest move everything under them.

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(installFlickerObserver);
});

const open = async (page: Page) => {
  await page.goto("/");
  await page.waitForFunction(() => window.gramMock !== undefined);
  const made = await page.evaluate(() => window.gramMock!.simulateQuietBusy());
  await page.evaluate((id) => {
    history.pushState({}, "", `/t/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, made.orchestratorThreadId);
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  return made;
};

const flickers = (page: Page) => page.evaluate(() => window.gramFlicker!.last);

test("workers resting between turns keep their places and heights in the sidebar", async ({
  page,
}) => {
  const made = await open(page);
  const workers = [made.editing, made.testing];
  const list = page.getByTestId("overview-workers").filter({
    has: page.locator(`[data-thread-id="${made.editing}"]`),
  });
  await expect(list.locator(`[data-thread-id="${made.editing}"]`)).toHaveAttribute(
    "data-tone",
    "working",
  );
  await frames(page, 10);
  const seen = await page.evaluate(async (ids) => {
    const mock = window.gramMock!;
    const places = new Set<string>();
    const tones = new Set<string>();
    const look = () => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="overview-worker"]')];
      places.add(
        rows
          .map((row) => {
            const { top, height } = row.getBoundingClientRect();
            return `${row.dataset["threadId"]}@${Math.round(top)}+${Math.round(height)}`;
          })
          .join(" "),
      );
      const first = rows.find((row) => row.dataset["threadId"] === ids[0]);
      tones.add(first?.dataset["tone"] ?? "");
    };
    const frame = async (count: number) => {
      for (let i = 0; i < count; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        look();
      }
    };
    for (let round = 0; round < 6; round++)
      for (const id of ids) {
        mock.simulateStatus(id, "idle");
        await frame(4);
        mock.simulateStatus(id, "running", "Running tests");
        await frame(4);
      }
    return { places: [...places], tones: [...tones].toSorted() };
  }, workers);
  // Each row says at once that its worker rests; where it stands doesn't follow.
  expect(seen.tones).toEqual(["idle", "working"]);
  expect(seen.places).toHaveLength(1);
});

test("a worker that rests for good moves under the one still at work", async ({ page }) => {
  const made = await open(page);
  const under = async () => {
    const ids = await page
      .getByTestId("overview-worker")
      .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset["threadId"]));
    return ids.indexOf(made.editing) > ids.indexOf(made.testing);
  };
  const row = page.locator(`[data-testid="overview-worker"][data-thread-id="${made.editing}"]`);
  await expect(row).toHaveAttribute("data-tone", "working");
  expect(await under()).toBe(false);
  await page.evaluate((id) => window.gramMock!.simulateStatus(id as never, "idle"), made.editing);
  await expect(row).toHaveAttribute("data-tone", "idle");
  expect(await under()).toBe(false);
  await expect.poll(under, { timeout: 15_000 }).toBe(true);
});

test("a connection that drops and comes back moves nothing on the page", async ({ page }) => {
  await open(page);
  await frames(page, 20);
  const seen = await page.evaluate(async () => {
    const boxes = new Set<string>();
    let banner = 0;
    const look = () => {
      const transcript = document.querySelector('[data-testid="transcript"]')!;
      const { top, height } = transcript.getBoundingClientRect();
      boxes.add(`${Math.round(top)}+${Math.round(height)}`);
      const shown = document.querySelector('[data-testid="connection-banner"]');
      if (shown !== null) banner++;
      return shown !== null;
    };
    window.gramMock!.simulateDisconnect();
    // Until the banner has come and gone; a feed's first retry is half a second away.
    for (let i = 0, gone = 0; i < 600 && gone < 10; i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (!look() && banner > 0) gone++;
    }
    return { boxes: [...boxes], banner };
  });
  expect(seen.banner).toBeGreaterThan(0);
  expect(seen.boxes).toHaveLength(1);
  await expect(page.getByTestId("connection-banner")).toHaveCount(0);
  const shifts = (await flickers(page)).filter((each) => each.kind === "layout-shift");
  expect(shifts).toEqual([]);
});
