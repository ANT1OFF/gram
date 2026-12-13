import type { Page } from "@playwright/test";

import { openPanelTab } from "../e2e/panel-tab";
import { openBoardSidebar } from "./board";
import type { Shot } from "./shots";

const panel = (page: Page) => page.getByTestId("workers-panel");

type PrShape = "green" | "pending" | "failing" | "conflict" | "changes";

/**
 * The board workspace's Workers list with its workers given PRs and plans through the mock's own
 * API, so the base build stages it too: one with a single PR, two with three (one of them running
 * a long activity), and one with eight in mixed states and a long title. `panelWidth` is the right
 * panel's.
 */
const openWorkersWithPrs = async (page: Page, panelWidth: number) => {
  await page.addInitScript((width) => {
    const stored = JSON.parse(localStorage.getItem("gram.layout") ?? "null") ?? {
      state: {},
      version: 1,
    };
    stored.state = { ...stored.state, panelWidth: width };
    localStorage.setItem("gram.layout", JSON.stringify(stored));
    const settings = JSON.parse(sessionStorage.getItem("gram.mock.settings") ?? "{}");
    settings.panel = { ...settings.panel, width };
    sessionStorage.setItem("gram.mock.settings", JSON.stringify(settings));
  }, panelWidth);
  const made = await openBoardSidebar(page);
  const workers: readonly {
    readonly id: string;
    readonly title?: string;
    readonly prs: readonly PrShape[];
    readonly step?: number;
    readonly doing?: string;
  }[] = [
    {
      id: made.working,
      prs: ["green", "failing", "pending"],
      step: 3,
      doing: "Running the end-to-end suite against the preview build of the docs site",
    },
    { id: made.waiting[0], prs: ["pending"], step: 2 },
    {
      id: made.waiting[1],
      title: "Update the web app's dependencies across every package in the monorepo",
      prs: ["green", "pending", "pending", "conflict", "pending", "green", "pending", "pending"],
      step: 1,
    },
    { id: made.inReview, prs: ["green", "changes", "pending"], step: 4 },
  ];
  await page.evaluate(async (list) => {
    const mock = window.gramMock!;
    const repo = "example/web";
    let next = 4100;
    const badge = (number: number, shape: string) => ({
      number,
      state: "OPEN",
      url: `https://github.com/${repo}/pull/${number}`,
      title: `Change ${number}`,
      isDraft: false,
      checks: shape === "pending" ? "pending" : shape === "failing" ? "failing" : "passing",
      headMatches: true,
      aheadOfPr: false,
      baseRef: "main",
      headRef: `feat/pr-${number}`,
      author: "jordan",
      additions: 40,
      deletions: 8,
      changedFiles: 3,
      updatedAt: "2026-06-15T07:20:00Z",
      mergeState:
        shape === "conflict"
          ? "DIRTY"
          : shape === "green"
            ? "CLEAN"
            : shape === "failing"
              ? "UNSTABLE"
              : "BLOCKED",
      ...(shape === "changes" ? { reviewDecision: "CHANGES_REQUESTED" } : {}),
    });
    for (const worker of list) {
      const id = worker.id as never;
      if (worker.title !== undefined) await mock.rename(id, worker.title);
      const prs = worker.prs.map((shape) => badge(next++, shape));
      for (const extra of prs.slice(1)) await mock.prBindExtra(id, repo, extra.number, false);
      const [own] = prs;
      mock.simulateRecap(id, {
        git: {
          repo: true,
          branch: own!.headRef,
          worktree: true,
          head: `mock-head-${own!.number}`,
          changesToken: `mock-workers-prs-${own!.number}`,
          changedFiles: 0,
          base: "origin/main",
          behindBase: 0,
          aheadBase: 2,
          conflicts: false,
          upstream: "synced",
          origin: repo,
          pr: own,
          extraPrs: prs.slice(1),
        },
        plan: {
          goal: "Ship it",
          steps: Array.from({ length: 7 }, (_, i) => ({
            id: `s${i}`,
            text: `Step ${i + 1}`,
            status: worker.step === undefined ? "done" : i < worker.step ? "done" : "todo",
            source: "agent",
          })),
          basis: "",
          updatedAt: 0,
          updatedBy: "agent",
        },
      } as never);
      if (worker.doing !== undefined) mock.simulateStatus(id, "running", worker.doing);
    }
  }, workers);
  await openPanelTab(page.getByTestId("right-panel"), "Workers");
  await panel(page)
    .locator(`[data-testid="workers-panel-row"][data-thread-id="${made.waiting[1]}"]`)
    .waitFor();
  await panel(page).getByTestId("overview-pr-more").first().waitFor();
  return made;
};

export const WORKERS_PRS_SHOTS: readonly Shot[] = [
  {
    name: "workers-prs",
    title:
      "Workers list at the panel's default width: one PR, three, eight in mixed states with a long title, and a long activity",
    open: async (page) => {
      await openWorkersWithPrs(page, 352);
    },
    element: panel,
  },
  {
    name: "workers-prs-narrow",
    title: "The same Workers list at the panel's narrowest",
    open: async (page) => {
      await openWorkersWithPrs(page, 240);
    },
    element: panel,
  },
  {
    name: "workers-prs-wide",
    title: "The same Workers list in a wide panel",
    open: async (page) => {
      await openWorkersWithPrs(page, 560);
    },
    element: panel,
  },
  {
    name: "workers-prs-card",
    title: "The eight-PR worker's hover card, listing all its PRs",
    modes: ["dark"],
    open: async (page) => {
      const made = await openWorkersWithPrs(page, 352);
      await panel(page)
        .locator(`[data-testid="workers-panel-row"][data-thread-id="${made.waiting[1]}"]`)
        .hover();
      await page.getByTestId("overview-worker-card").waitFor();
    },
    element: (page) => page.getByTestId("overview-worker-card"),
  },
];
