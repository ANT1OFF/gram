import type { Page } from "@playwright/test";

/**
 * Show activity on for orchestrators before the page loads, as a reader who chose it: feature
 * cards, event lines and digests are what the clean chat leaves out.
 */
export const withActivity = (page: Page) =>
  page.addInitScript(() => {
    if (localStorage.getItem("gram.activity") !== null) return;
    localStorage.setItem(
      "gram.activity",
      JSON.stringify({ state: { orchestrator: true, thread: true }, version: 1 }),
    );
  });
