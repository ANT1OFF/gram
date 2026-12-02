import type { Page } from "@playwright/test";

import type { Shot } from "./shots";

const openNew = async (page: Page, before?: (page: Page) => Promise<void>) => {
  await page.goto("/");
  await page.waitForFunction(() => window.gramMock !== undefined);
  if (before) await before(page);
  await page.evaluate(() => {
    history.pushState({}, "", "/new");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.getByRole("combobox", { name: "Start from" }).waitFor();
};

export const START_FROM_SHOTS: readonly Shot[] = [
  {
    name: "start-from-results",
    title: "New: Start from matching an issue and a PR",
    open: async (page) => {
      await openNew(page);
      await page.getByRole("combobox", { name: "Start from" }).fill("the");
      await page.getByRole("option").first().waitFor();
    },
  },
  {
    name: "start-from-picked",
    title: "New: an issue picked, quoted in the draft, the branch named from it",
    open: async (page) => {
      await openNew(page);
      await page.getByRole("combobox", { name: "Start from" }).fill("#42");
      await page.getByRole("option").first().click();
      await page.getByTestId("start-from-quote").waitFor();
    },
  },
  {
    name: "start-from-signed-out",
    title: "New: Start from without the GitHub CLI signed in",
    open: async (page) => {
      await openNew(page, (p) =>
        p.evaluate(() =>
          (window.gramMock as unknown as { setMockGhReach: (r: string) => void }).setMockGhReach(
            "signedOut",
          ),
        ),
      );
      await page.getByTestId("start-from-note").waitFor();
    },
  },
  {
    name: "palette-issues",
    title: "Palette: issues assigned to you, once something is typed",
    open: async (page) => {
      await page.goto("/");
      await page.waitForFunction(() => window.gramMock !== undefined);
      await page.getByRole("button", { name: "Search Ctrl+K" }).click();
      await page.getByTestId("command-palette").getByRole("combobox").fill("issue");
      await page.getByText("Issues assigned to you").waitFor();
    },
  },
];
