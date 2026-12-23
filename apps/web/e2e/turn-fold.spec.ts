import { expect, test, type Page } from "@playwright/test";

import { threadRow } from "./thread-row";
import { openContents } from "./titlebar-menu";

/**
 * The page's clock, held at `START` plus `ms`. The mock stamps a turn's start and end with it, so a
 * held clock gives the turn an exact duration whatever the machine's speed.
 */
const START = new Date("2026-06-15T10:00:00+02:00").getTime();
const clockAt = (page: Page, ms: number) => page.clock.setFixedTime(new Date(START + ms));

/** Opens t-flaky and approves its push, so the scripted turn runs to its end. */
async function finishFlaky(page: Page) {
  await clockAt(page, 0);
  await page.goto("/t/t-flaky");
  const approval = page.getByTestId("approval-card");
  await expect(approval).toContainText("Sends commits to the shared repository.", {
    timeout: 20_000,
  });
  await clockAt(page, 72_000);
  // Pressed where it is: a driver's click may scroll up to the button first, and a turn that ends
  // under a reader who scrolled up stays open.
  await approval.getByTestId("approval-allow").evaluate((button: HTMLElement) => button.click());
  const row = page.getByTestId("turn-fold");
  await expect(row).toHaveAttribute("data-state", "worked", { timeout: 30_000 });
  return row;
}

test("a finished turn folds to one row and keeps its last words and offer", async ({ page }) => {
  const row = await finishFlaky(page);
  const transcript = page.getByTestId("transcript");

  await expect(row).toHaveText("Worked for 1m 12s · 5 tools");
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(transcript.getByText("Done. Summary:")).toBeVisible();
  await expect(transcript.getByText("Fix the same sleep in poll.test.ts")).toBeVisible();
  await expect(transcript.getByTestId("chapter")).toHaveCount(0);
  await expect(transcript.getByTestId("tool-group")).toHaveCount(0);
  await expect(transcript.getByTestId("tool-card")).toHaveCount(0);
  await expect(transcript.getByText("I'll start by reading the test")).toBeHidden();

  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(transcript.getByTestId("chapter")).toHaveCount(3);
  await expect(transcript.getByText("I'll start by reading the test")).toBeVisible();
});

test("a thread remembers the turn you opened", async ({ page }) => {
  const row = await finishFlaky(page);
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");

  await threadRow(page, "t-deps").click();
  await expect(page).toHaveURL(/\/t\/t-deps$/);
  await threadRow(page, "t-flaky").click();
  await expect(page).toHaveURL(/\/t\/t-flaky$/);
  await expect(page.getByTestId("turn-fold")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("transcript").getByTestId("chapter")).toHaveCount(3);
});

test("a restart forgets the turn you opened", async ({ page }) => {
  await page.goto("/t/t-deps");
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  // A finished turn the mock doesn't keep, put back the same after the reload.
  const put = () =>
    page.evaluate(() => {
      const mock = window.gramMock!;
      const at = Date.now();
      mock.simulateMessage(
        "t-deps" as never,
        {
          id: "kept-prompt",
          role: "user",
          metadata: { createdAt: at, turnId: "kept" },
          parts: [{ type: "text", text: "Check it" }],
        } as never,
      );
      mock.simulateMessage(
        "t-deps" as never,
        {
          id: "kept-reply",
          role: "assistant",
          metadata: { createdAt: at, turnId: "kept", turnEnd: { at, reason: "completed" } },
          parts: ["one", "two"]
            .flatMap((id): object[] => [
              { type: "text", text: `Checking ${id}.` },
              {
                type: "tool-Bash",
                toolCallId: id,
                state: "output-available",
                input: { command: id },
                output: "ok",
              },
            ])
            .concat({ type: "text", text: "It holds." }),
        } as never,
      );
    });
  await put();
  const row = page.locator('[data-message-id="kept-reply"]').getByTestId("turn-fold");
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await put();
  await expect(row).toHaveAttribute("aria-expanded", "false");
});

test("while a turn runs its steps stay in view, unless the reader folds them", async ({ page }) => {
  await clockAt(page, 0);
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("approval-card")).toBeVisible({ timeout: 20_000 });
  const transcript = page.getByTestId("transcript");
  const row = page.getByTestId("turn-fold");

  await expect(row).toHaveAttribute("data-state", "running");
  // Under a second in, there is no time worth saying yet; then the row counts up while it runs.
  await expect(row).toHaveText("Working · 4 tools");
  await clockAt(page, 38_000);
  await expect(row).toHaveText("Working for 38s · 4 tools");
  await clockAt(page, 41_000);
  await expect(row).toHaveText("Working for 41s · 4 tools");
  await expect(transcript.getByText("The test passes 20/20 now.")).toBeVisible();
  // The command under way is its approval card, which shows it whole in place of its row.
  const underWay = transcript.getByTestId("approval-card");
  await expect(underWay).toBeVisible();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(transcript.getByText("Confirmed: 3 of 20 runs fail.")).toBeVisible();

  // Folded by hand, only its finished steps go: the one under way stays.
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(transcript.getByText("Confirmed: 3 of 20 runs fail.")).toBeHidden();
  await expect(transcript.getByText("The test passes 20/20 now.")).toBeVisible();
  await expect(underWay).toBeVisible();
});

test("a stopped turn says so", async ({ page }) => {
  await clockAt(page, 0);
  await page.goto("/t/t-flaky");
  const approval = page.getByTestId("approval-card");
  await expect(approval).toBeVisible({ timeout: 20_000 });
  await clockAt(page, 20_000);
  // Stop withdraws the card the turn waits on, as the server's does, and the turn ends there.
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(approval).toHaveCount(0);
  const row = page.getByTestId("turn-fold");
  await expect(row).toHaveAttribute("data-state", "stopped");
  await expect(row).toHaveText("Stopped after 20s · 4 tools");
});

test("Stop names its shortcut, and the shortcut stops the turn", async ({ page }) => {
  await page.goto("/t/t-flaky");
  const approval = page.getByTestId("approval-card");
  await expect(approval).toBeVisible({ timeout: 20_000 });
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  // Only waiting on the approval, nothing runs: Stop steps back to an outline with no turning
  // ring, and the card's Allow once is the primary step.
  await expect(stop).toHaveAttribute("data-waiting", "");
  await expect(page.getByTestId("stop-ring")).toHaveCount(0);
  await stop.hover();
  await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toHaveText(
    /^Stop the turn instead of answering \((⌘|Ctrl\+)\.\)$/,
  );

  await page.getByLabel("Message", { exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+Period");
  // As with a click, the card is withdrawn and the turn stops.
  await expect(approval).toHaveCount(0);
  await expect(page.getByTestId("turn-fold")).toHaveAttribute("data-state", "stopped");
  await expect(stop).toBeHidden();
});

test("a failed turn keeps its failed tool and error card in view", async ({ page }) => {
  await page.goto("/t/t-deps");
  await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const at = Date.now();
    const mock = window.gramMock!;
    mock.simulateMessage("t-deps" as never, {
      id: "failed-prompt",
      role: "user",
      metadata: { createdAt: at - 161_000 },
      parts: [{ type: "text", text: "Push the branch" }],
    });
    mock.simulateMessage(
      "t-deps" as never,
      {
        id: "failed-reply",
        role: "assistant",
        metadata: { turnEnd: { at, reason: "error" } },
        parts: [
          { type: "text", text: "Reading the remote config.", state: "done" },
          {
            type: "tool-Read",
            toolCallId: "read",
            state: "output-available",
            input: { file_path: "/repo/.git/config" },
            output: "",
          },
          { type: "text", text: "Pushing now.", state: "done" },
          {
            type: "tool-Bash",
            toolCallId: "push",
            state: "output-error",
            input: { command: "git push" },
            errorText: "remote rejected",
          },
          {
            type: "data-agent-error",
            id: "error-failed",
            data: { kind: "network", text: "The connection dropped.", retryable: false, at },
          },
        ],
      } as never,
    );
  });
  const reply = page.locator('[data-message-id="failed-reply"]');
  const row = reply.getByTestId("turn-fold");
  await expect(row).toHaveText("Failed after 2m 41s · 2 tools· 1 failed");
  await expect(reply.getByText("Pushing now.")).toBeVisible();
  await expect(reply.locator('[data-tool-call-id="push"]')).toBeVisible();
  await expect(reply.getByTestId("agent-error")).toContainText("The connection dropped.");
  await expect(reply.getByText("Reading the remote config.")).toBeHidden();
  await expect(reply.locator('[data-tool-call-id="read"]')).toHaveCount(0);
});

test("Find opens the fold around a hit", async ({ page }) => {
  const row = await finishFlaky(page);
  await page.keyboard.press("ControlOrMeta+f");
  await page.getByLabel("Find in thread").fill("Confirmed: 3 of 20");
  await expect(page.getByTestId("find-status")).toHaveText("1 of 1");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByTestId("transcript").getByText("Confirmed: 3 of 20 runs fail."),
  ).toBeInViewport();
});

test("a chapter jump opens the fold it lands in", async ({ page }) => {
  const row = await finishFlaky(page);
  await openContents(page);
  await page.getByTestId("toc").getByRole("menuitem", { name: "Fix", exact: true }).click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("transcript").getByTestId("chapter")).toHaveCount(3);
});
