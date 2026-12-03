import { expect } from "@playwright/test";

import { openPanelTab } from "../e2e/panel-tab";
import type { Shot } from "./shots";

// Context handed to the thread's agent from where the user is looking: a failing check's job.

export const AGENT_CONTEXT_SHOTS: readonly Shot[] = [
  {
    name: "pr-check-inspected",
    title:
      "A failing check's job inspected in the PR panel: its step and evidence, with Ask agent to fix (before: no send)",
    open: async (page) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/t/t-flaky");
      await openPanelTab(page.getByTestId("right-panel"), "PR");
      await page.getByTestId("check-inspect").first().click();
      await expect(page.getByTestId("check-fix")).toBeVisible();
      await page.getByTestId("ci-job-detail").scrollIntoViewIfNeeded();
    },
    element: (page) => page.getByTestId("pr-panel"),
  },
];
