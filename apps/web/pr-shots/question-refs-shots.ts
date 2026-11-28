import { expect, type Page } from "@playwright/test";

import { openOrchestrator, threadRow } from "../e2e/thread-row";
import type { Shot } from "./shots";

/**
 * A worker's forwarded question that carries what to open: its mock copied into the workspace's
 * shared folder from the machine it ran on, a screenshot, and a link. A base from before refs shows
 * the same question without them.
 */
const questionWithRefs = async (page: Page, phone: boolean) => {
  await page.goto("/t/t-flaky");
  await threadRow(page, "t-flaky").waitFor();
  const made = await page.evaluate(() => window.gramMock!.simulateWorkerQuestions());
  await openOrchestrator(page, made.orchestratorThreadId);
  await page.evaluate(async (workspaceId) => {
    const mock = window.gramMock!;
    const ledger = await mock.orchestratorLedger(workspaceId);
    const question = ledger.questions?.find((each) => each.id === "WQ1");
    if (question === undefined) throw new Error("no WQ1");
    const shared = "/home/dev/.gram/shared/ws-1/attachments/build-box-3f9c2a1b7d/retry-queue";
    await mock.simulateWorkerQuestion({
      ...question,
      refs: [
        `${shared}/v1.html#b-keep-for-replay`,
        `${shared}/shots/b-keep-for-replay-dark.png`,
        "https://example.com/docs/retry-queue",
      ],
    });
  }, made.workspaceId);
  if (phone) {
    // At a phone's width the orchestrator's own card for the question is the screen.
    await page.setViewportSize({ width: 390, height: 844 });
    const refs = page.getByTestId("question-refs").last();
    await refs.scrollIntoViewIfNeeded();
    await expect(refs).toBeVisible();
    return;
  }
  await page.keyboard.press("ControlOrMeta+Shift+KeyI");
  await page.getByTestId("inbox").waitFor();
  await page
    .locator(`[data-testid="inbox-item"][data-key="ask:worker-question:${made.workspaceId}:WQ1"]`)
    .click();
  await expect(page.getByTestId("inbox-detail")).toContainText("retry queue");
};

export const QUESTION_REFS_SHOTS: readonly Shot[] = [
  {
    name: "question-refs",
    title:
      "A worker's question in the Inbox with an Open button per reference: its mock page, a screenshot and a link (before: none)",
    open: (page) => questionWithRefs(page, false),
  },
  {
    name: "question-refs-phone",
    title: "At a phone's width, the same question and its Open buttons",
    open: (page) => questionWithRefs(page, true),
  },
];
