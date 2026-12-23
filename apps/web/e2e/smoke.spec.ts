import { expect, test } from "@playwright/test";
import { threadRow } from "./thread-row";

test("streams a scripted thread, approves a request and sends a queued message", async ({
  page,
}) => {
  // The script holds its turn just after the opening line. Unheld, the line folds into the running
  // turn's row as soon as the next words start, a moment later at the mock's speed: a
  // cold browser often missed it between polls.
  await page.addInitScript(() => {
    window.gramMockHoldGates = true;
  });
  await page.goto("/t/t-flaky");

  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByText("I'll start by reading the test")).toBeVisible();
  await page.evaluate(() => window.gramMock?.release("flaky-read"));

  const composer = page.getByLabel("Message", { exact: true });
  await composer.fill("also update the changelog");
  // ⌥↵ queues for after the turn; ↵ and ⌘↵ would steer it into the running one.
  await composer.press("Alt+Enter");
  const queue = page.getByTestId("queue");
  await expect(queue.getByTestId("queue-item")).toContainText("also update the changelog");

  const approval = page.getByTestId("approval-card");
  await expect(approval).toContainText("Sends commits to the shared repository.", {
    timeout: 20_000,
  });
  await approval.getByTestId("approval-allow").click();
  await expect(approval).toBeHidden();

  await expect(
    page.getByTestId("message-user").filter({ hasText: "also update the changelog" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(queue).toBeHidden();
});

test("the overview lists solo threads with their status in words, the parked ones folded", async ({
  page,
}) => {
  await page.goto("/");
  await expect(threadRow(page, "t-question")).toHaveAccessibleName(/, Needs input$/);
  // The overview has no Pinned group of its own: a pinned thread is a solo row like any other.
  await expect(threadRow(page, "t-release")).toContainText("Release checklist");
  // Parked starts folded.
  const parked = page.getByTestId("overview-parked");
  await expect(threadRow(page, "t-grpc")).toBeHidden();
  await parked.getByRole("button", { name: /Archived/ }).click();
  await expect(threadRow(page, "t-grpc")).toBeVisible();
  await expect(parked).toContainText("Spike: gRPC transport");
});
