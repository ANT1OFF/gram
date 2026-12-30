import { expect, test, type Page } from "@playwright/test";

import { startHarness, type Harness } from "./harness";
import { startSlowLink, UNLIMITED, type SlowLink } from "./slow-link";

// How long a message is nowhere: from Enter until the conversation or the queue shows it, over a
// real server and link. Opt in with GRAM_PERF_SEND=1.
const PERF = process.env["GRAM_PERF_SEND"] === "1";
test.skip(!PERF, "set GRAM_PERF_SEND=1 to measure how soon a sent message shows");
test.describe.configure({ mode: "serial" });

declare global {
  interface Window {
    sentMessage: Promise<{ cleared: number; shown: number }>;
  }
}

const SLOW = { latencyMs: 400, bytesPerSecond: Infinity };
let h: Harness;
let link: SlowLink;
let page: Page;
const results: string[] = [];

test.beforeAll(async ({ browser }) => {
  h = await startHarness();
  link = await startSlowLink(() => h.origin_url());
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
});
test.afterAll(async () => {
  await page?.close();
  await link?.close();
  await h?.stop();
  console.log(results.join("\n"));
});

const box = () => page.getByRole("combobox", { name: "Message", exact: true });

/** Presses `key` on a draft of `text`, and says when it left the box and when it showed again. */
const measure = async (label: string, text: string, key = "Enter", meanwhile?: () => void) => {
  await box().fill(text);
  await page.evaluate((wanted) => {
    let pressed = 0;
    let cleared: number | undefined;
    window.addEventListener("keydown", () => (pressed ||= performance.now()), { capture: true });
    window.sentMessage = new Promise((resolve) => {
      const look = () => {
        const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
        if (pressed > 0) {
          if (cleared === undefined && field?.value === "") cleared = performance.now();
          const found = [
            ...document.querySelectorAll(
              '[data-testid="message-user"], [data-testid="queue-item"]',
            ),
          ].some((each) => each.textContent?.includes(wanted));
          if (found) {
            const at = performance.now();
            return resolve({ cleared: (cleared ?? at) - pressed, shown: at - pressed });
          }
        }
        requestAnimationFrame(look);
      };
      look();
    });
  }, text);
  await box().press(key);
  meanwhile?.();
  const { cleared, shown: at } = await page.evaluate(() => window.sentMessage);
  results.push(
    `${label}: left the box ${cleared.toFixed(0)} ms, shown ${at.toFixed(0)} ms, nowhere ${Math.max(0, at - cleared).toFixed(0)} ms`,
  );
};
const idle = () =>
  expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0, {
    timeout: 30_000,
  });
const running = () => expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

test("measures each way a message is sent", async () => {
  await h.open(page, "/new");
  await page.getByRole("combobox", { name: "Project path" }).fill(h.repo);
  await expect(page.getByTestId("folder-status")).toBeVisible();
  await page.getByRole("combobox", { name: "First prompt" }).fill("hello");
  await page.getByRole("button", { name: "Start chat" }).click();
  await expect(page).toHaveURL(/\/t\/[^/]+$/, { timeout: 30_000 });
  const path = new URL(page.url()).pathname;
  await expect(page.getByText("echo: hello")).toBeVisible();

  const kept = await page.evaluate(() => localStorage.getItem("gram-origin-key"));
  const cookies = await page.context().cookies();
  await page.context().addCookies(
    cookies.map(({ name, value }) => ({
      name,
      value,
      url: link.origin,
      httpOnly: true,
      sameSite: "Strict" as const,
    })),
  );
  await page.addInitScript((key) => localStorage.setItem("gram-origin-key", key!), kept);
  await page.goto(`${link.origin}${path}`);
  await expect(page.getByText("echo: hello")).toBeVisible();

  for (const [name, profile] of [
    ["fast link", UNLIMITED],
    ["400 ms link", SLOW],
  ] as const) {
    link.set(profile);
    await measure(`${name}, idle thread`, `idle on ${name}`);
    await expect(page.getByText(`echo: idle on ${name}`)).toBeVisible();
    await idle();
    await box().fill("/stream{800}");
    await box().press("Enter");
    await running();
    await measure(`${name}, steered into a turn`, `steer on ${name}`);
    await measure(`${name}, queued behind a turn`, `queue on ${name}`, "Alt+Enter");
    await expect(page.getByText(`echo: queue on ${name}`)).toBeVisible({ timeout: 30_000 });
    await idle();
  }
  await measure(
    "400 ms link, dropped 100 ms after Enter for 1 s, idle",
    "drop while idle",
    "Enter",
    () => {
      setTimeout(() => link.outage(true), 100);
      setTimeout(() => link.outage(false), 1100);
    },
  );
});
