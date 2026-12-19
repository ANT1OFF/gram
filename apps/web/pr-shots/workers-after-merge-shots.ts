import { expect, type Page } from "@playwright/test";

import { openPanelTab } from "../e2e/panel-tab";
import { openOrchestrator, threadRow } from "../e2e/thread-row";
import type { Shot } from "./shots";

const panel = (page: Page) => page.getByTestId("workers-panel");

/**
 * The ⌘J scenario's Workers list with its worker merged today turned into a release still under
 * way after its merge: plan steps left and, when `running`, a turn at work. Staged through the
 * mock's own API (`simulateRecap`, `simulateStatus`), so the base build stages it too.
 */
const openReleaseAfterMerge = async (page: Page, running: boolean) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.goto("/t/t-flaky");
  await threadRow(page, "t-flaky").waitFor();
  const made = await page.evaluate(async (atWork) => {
    const mock = window.gramMock!;
    const workers = await mock.simulateWorkers();
    const id = workers.doneToday;
    await mock.rename(id, "Release 2.4.0");
    const branch = "feat/rate-headers-retry";
    mock.simulateRecap(id, {
      git: {
        repo: true,
        branch,
        worktree: true,
        head: "431".padEnd(40, "0"),
        changesToken: "mock-release-431",
        changedFiles: 0,
        base: "origin/main",
        behindBase: 1,
        aheadBase: 0,
        conflicts: false,
        upstream: "synced",
        origin: "example/api",
        pr: {
          number: 431,
          state: "MERGED",
          url: "https://github.com/example/api/pull/431",
          title: "Release 2.4.0",
          isDraft: false,
          checks: "passing",
          headMatches: true,
          aheadOfPr: false,
          baseRef: "main",
          headRef: branch,
        },
      },
      plan: {
        goal: "Release 2.4.0",
        steps: ["Merge the release PR", "Build", "Sign", "Publish", "Announce"].map((text, i) => ({
          id: `s${i}`,
          text,
          status: i === 0 ? "done" : i === 1 ? "doing" : "todo",
          source: "agent",
        })),
        basis: "",
        updatedAt: 0,
        updatedBy: "agent",
      },
    } as never);
    if (atWork) mock.simulateStatus(id, "running", "Signing the macOS build");
    return workers;
  }, running);
  await openOrchestrator(page, made.orchestratorThreadId);
  await page.waitForLoadState("networkidle");
  await openPanelTab(page.getByTestId("right-panel"), "Workers");
  await expect(panel(page).getByTestId("workers-panel-row").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
};

export const WORKERS_AFTER_MERGE_SHOTS: readonly Shot[] = [
  {
    name: "workers-after-merge-running",
    title:
      "A release worker whose PR merged, still at work with 4 of 5 plan steps left: under Working with its live line, counted live (before: Waiting, with the merged dot)",
    open: async (page) => {
      await openReleaseAfterMerge(page, true);
    },
    element: panel,
  },
  {
    name: "workers-after-merge-between-turns",
    title:
      "The same worker between turns, plan steps still left: live, saying so (before: filed under Done, folded away)",
    open: async (page) => {
      await openReleaseAfterMerge(page, false);
    },
    element: panel,
  },
];
