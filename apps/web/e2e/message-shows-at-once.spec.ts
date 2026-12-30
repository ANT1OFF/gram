import type { ThreadId } from "@gram/contracts";
import { expect, test, type Page } from "@playwright/test";

import { seedTheme } from "./seed-theme";

// A message pressed Enter on against a slow server: in its place at once, one all the way, and
// nothing moves as the server's own copy takes over.

const REST = "t-deps";

interface Seen {
  /** How many times the message was on screen, on each frame. */
  readonly counts: readonly number[];
  /** Where its words stood in the window, on each frame once the view had settled on it. */
  readonly tops: readonly number[];
  readonly heights: readonly number[];
}

declare global {
  interface Window {
    seen: { stop: () => Seen };
    /** Lets the server take the messages it holds back. */
    takeMessages: () => void;
  }
}

/** Has the mock server take each message only once `takeMessages` says so. */
const slow = (page: Page) =>
  page.evaluate(() => {
    const mock = window.gramMock!;
    let held: (() => void)[] = [];
    window.takeMessages = () => {
      for (const go of held) go();
      held = [];
    };
    const wait = () => new Promise<void>((resolve) => held.push(resolve));
    const send = mock.send.bind(mock);
    mock.send = async (...args) => (await wait(), send(...args));
    const steer = mock.steer.bind(mock);
    mock.steer = async (...args) => (await wait(), steer(...args));
  });
const take = (page: Page) => page.evaluate(() => window.takeMessages());

const open = async (page: Page, thread: string) => {
  await seedTheme(page, { palette: "neutral-dark", mode: "dark", motion: "off" });
  await page.goto(`/t/${thread}`);
  const box = page.getByRole("combobox", { name: "Message", exact: true });
  await expect(box).toBeVisible();
  await slow(page);
  return box;
};

/** Looks at every frame from now on, from the first that has the message. */
const watch = (page: Page, words: string) =>
  page.evaluate((text) => {
    const counts: number[] = [];
    const tops: number[] = [];
    const heights: number[] = [];
    let on = true;
    const look = () => {
      if (!on) return;
      const found = [
        ...document.querySelectorAll('[data-testid="message-user"], [data-testid="queue-item"]'),
      ].filter((each) => each.textContent?.includes(text));
      if (found.length > 0 || counts.length > 0) {
        counts.push(found.length);
        const row = found[0]?.closest("[data-index]") ?? found[0];
        if (row !== undefined) {
          tops.push(Math.round(row.getBoundingClientRect().top));
          heights.push(Math.round(row.getBoundingClientRect().height));
        }
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    window.seen = {
      stop: () => {
        on = false;
        return { counts, tops, heights };
      },
    };
  }, words);

const outgoing = (page: Page) => page.getByTestId("message-outgoing");

for (const [where, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test(`a message sent at rest stands still while the server takes it (${where})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const box = await open(page, REST);
    // The agent hasn't answered yet, so what moves is the message alone.
    await page.evaluate(() => {
      window.gramMockHoldGates = true;
    });
    await watch(page, "Bump the lockfile too");
    await box.fill("Bump the lockfile too");
    await box.press("Enter");
    await expect(box).toHaveValue("");
    await expect(outgoing(page)).toHaveText("Sending…");
    await take(page);
    await expect(outgoing(page)).toHaveCount(0);
    const { counts, tops, heights } = await page.evaluate(() => window.seen.stop());
    expect(new Set(counts)).toEqual(new Set([1]));
    expect(new Set(heights).size).toBe(1);
    expect(tops.at(-1)).toBeGreaterThan(0);
  });
}

test("a steer keeps its place under the answer that goes on above it", async ({ page }) => {
  await page.addInitScript(() => {
    window.gramMockHoldGates = true;
  });
  const box = await open(page, "t-flaky");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await page.evaluate(() =>
    window.gramMock!.simulateChunks("t-flaky" as ThreadId, "going-on" as never, [
      { type: "start", messageId: "going-on" },
      { type: "text-start", id: "t" },
    ]),
  );
  const line = async (n: number) => {
    await page.evaluate(
      (i) =>
        window.gramMock!.simulateChunks("t-flaky" as ThreadId, "going-on" as never, [
          { type: "text-delta", id: "t", delta: `Line ${i} of an answer under way.\n\n` },
        ]),
      n,
    );
    await expect(page.getByText(`Line ${n} of an answer under way.`)).toBeAttached();
  };
  // Enough to fill the view, which then follows the end.
  for (let n = 0; n < 24; n++) await line(n);
  await expect(page.getByText("Line 23 of an answer under way.")).toBeInViewport();
  await watch(page, "Use the fake clock");
  await box.fill("Use the fake clock");
  await box.press("Enter");
  await expect(outgoing(page)).toHaveText("Sending…");
  await expect(outgoing(page)).toBeInViewport();
  for (let n = 24; n < 32; n++) await line(n);
  const { counts, tops } = await page.evaluate(() => window.seen.stop());
  expect(new Set(counts)).toEqual(new Set([1]));
  // The message stands where it is as the answer grows over it.
  expect(tops.length).toBeGreaterThan(8);
  expect(new Set(tops.slice(3)).size).toBe(1);
  await expect(page.getByTestId("message-user").last()).toContainText("Use the fake clock");
});

test("behind a running turn it stands in the queue at once, in the row it keeps", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.gramMockHoldGates = true;
  });
  const box = await open(page, "t-flaky");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await watch(page, "Then the changelog");
  await box.fill("Then the changelog");
  await box.press("Alt+Enter");
  const row = page.getByTestId("queue-item").filter({ hasText: "Then the changelog" });
  await expect(row.getByTestId("message-outgoing")).toHaveText("Sending…");
  await take(page);
  await expect(row.getByRole("button", { name: "Edit" })).toBeVisible();
  const { counts, heights } = await page.evaluate(() => window.seen.stop());
  expect(new Set(counts)).toEqual(new Set([1]));
  expect(new Set(heights).size).toBe(1);
});

test("a dropped connection and a reload leave one message, or say it wasn't sent", async ({
  page,
}) => {
  const box = await open(page, REST);
  await box.fill("Across the drop");
  await box.press("Enter");
  await expect(outgoing(page)).toBeVisible();
  await page.evaluate(() => window.gramMock!.simulateDisconnect());
  await take(page);
  const sent = page.getByTestId("message-user").filter({ hasText: "Across the drop" });
  await expect(outgoing(page)).toHaveCount(0);
  await expect(sent).toHaveCount(1);

  await box.fill("Cut off by a reload");
  await box.press("Enter");
  const cut = page.getByText("Cut off by a reload");
  await expect(cut).toHaveCount(1);
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "Not sent" })).toBeVisible();
  await expect(cut).toHaveCount(1);
  await page.getByRole("button", { name: "Put back in the box" }).click();
  await expect(box).toHaveValue("Cut off by a reload");
});
