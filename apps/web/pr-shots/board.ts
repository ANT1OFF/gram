import type { Page } from "@playwright/test";

import { openOrchestrator, threadRow } from "../e2e/thread-row";

/** The Work list beside the orchestrator in view, opened where it isn't. */
export const openWorkList = async (page: Page) => {
  const list = page.getByTestId("workers-panel");
  if (!(await list.isVisible())) await page.keyboard.press("ControlOrMeta+KeyJ");
  await list.waitFor();
};

/**
 * The mock's "board" workspace beside the seeded threads, with the window tall enough for a long
 * menu. Resolves with the thread ids the scenario made.
 */
export const openBoardSidebar = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/t/t-flaky");
  await threadRow(page, "t-flaky").waitFor();
  const made = await page.evaluate(() => window.gramMock!.simulateOrchestration("board"));
  await openOrchestrator(page, made.orchestratorThreadId);
  await threadRow(page, made.working).waitFor();
  return made;
};
