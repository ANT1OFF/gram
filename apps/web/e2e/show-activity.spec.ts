import { expect, test } from "@playwright/test";

import { openOrchestrator, threadRow } from "./thread-row";

// "Show activity": the header's switch takes every tool call and fold row out of the transcript
// and leaves the words, and stays off across a reload.

test("the header's switch hides the agent's tool calls and brings them back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const transcript = page.locator('[data-thread-view="t-flaky"]');
  const work = transcript.locator(
    '[data-testid="tool-group"], [data-testid="tool-card"], [data-testid="turn-fold"]',
  );
  await expect(work.first()).toBeVisible();
  const words = await transcript.getByTestId("message-assistant").count();
  expect(words).toBeGreaterThan(0);

  // Alone in the window the thread's header is in the title bar, outside its view.
  const toggle = page.getByTestId("show-activity");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(page.getByTestId("show-activity")).toHaveAttribute("aria-pressed", "false");
  // In the title bar an icon like the rest of the bar: its name is its label and its hover's.
  await expect(page.getByTestId("show-activity")).toHaveAccessibleName("Show activity");
  await expect(work).toHaveCount(0);
  await expect(transcript.getByTestId("message-user").first()).toBeVisible();

  // Kept across a reload: it is the reader's choice for every thread, not this visit's.
  await page.reload();
  await expect(page.getByTestId("show-activity")).toHaveAttribute("aria-pressed", "false");
  await expect(work).toHaveCount(0);

  await page.getByTestId("show-activity").click();
  await expect(work.first()).toBeVisible();
});

test("its shortcut switches it from the keyboard, and the View menu names the keys", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1680, height: 900 });
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const toggle = page.getByTestId("show-activity");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ControlOrMeta+Alt+5");
  await expect(page.getByTestId("show-activity")).toHaveAttribute("aria-pressed", "false");

  await page.getByTestId("titlebar-overflow").click();
  await page.getByTestId("menu-view").click();
  const item = page.getByTestId("menu-activity");
  await expect(item).toHaveAttribute("aria-checked", "false");
  await expect(item).toContainText(/5/);
  await item.click();
  await expect(page.getByTestId("show-activity")).toHaveAttribute("aria-pressed", "true");
});

test("switched as an answer lands, the chat still follows what arrives", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateOrchestration("board"));
  await openOrchestrator(page, made.orchestratorThreadId);
  const toggle = page.getByTestId("show-activity");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  const answer = (id: string, text: string, press: boolean) =>
    page.evaluate(
      async ({ thread, id, text, press }) => {
        const view = document.querySelector(`[data-thread-view="${thread}"]`)!;
        const landed = new Promise<void>((resolve) => {
          new MutationObserver((_, watch) => {
            if (view.querySelector(`[data-message-id="${id}"]`) === null) return;
            watch.disconnect();
            if (press)
              document.querySelector<HTMLElement>('[data-testid="show-activity"]')!.click();
            resolve();
          }).observe(view, { childList: true, subtree: true });
        });
        window.gramMock!.simulateMessage(
          thread as never,
          {
            id,
            role: "assistant",
            parts: [{ type: "text", text, state: "done" }],
          } as never,
        );
        await landed;
      },
      { thread: made.orchestratorThreadId, id, text, press },
    );
  const long = Array.from({ length: 40 }, (_, at) => `Paragraph ${at} of the answer.`).join("\n\n");
  await answer("m-long", long, true);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Paragraph 39 of the answer.")).toBeInViewport();
  await answer("m-next", "The next thing said.", false);
  await expect(page.getByText("The next thing said.")).toBeInViewport();
});
