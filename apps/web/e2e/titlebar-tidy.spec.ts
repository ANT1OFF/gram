import { expect, test, type Page } from "@playwright/test";

import { closeMenus } from "./titlebar-menu";

import { slowdown } from "./slowdown";
import { pressFirstWorkspaceKey } from "./thread-row";

// Tidy up in the title bar's "…", for the workspace the window is on: in words,
// beside Workers and Pause, which a solo thread's "…" leaves out. Mock state lives in memory, so
// every step after the seed stays inside the app.

const MOCK_SETTINGS_KEY = "gram.mock.settings";

const start = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(
    ([key]) => {
      if (sessionStorage.getItem(key) === null) {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            // The default appearance is dark whatever the system says; the light shot needs it to follow.
            appearance: { mode: "system" },
            panel: { open: false },
          }),
        );
      }
    },
    [MOCK_SETTINGS_KEY] as const,
  );
  await page.goto("/t/t-flaky");
  await page.getByLabel("Message", { exact: true }).waitFor();
};

const titlebar = (page: Page) => page.getByTestId("shell-titlebar");

/** Opens the title bar's "…", then its workspace's submenu, and resolves with its Tidy up. */
const openTidy = async (page: Page) => {
  await titlebar(page).getByTestId("titlebar-overflow").click();
  await page.getByTestId("titlebar-overflow-menu").getByTestId("menu-workspace").click();
  return page.getByTestId("titlebar-menu-workspace").getByTestId("folded-tidy");
};

test("a solo thread's title bar offers no Tidy up", async ({ page }) => {
  await start(page);
  await page.evaluate(async () => {
    const mock = window.gramMock!;
    const [project] = await mock.listProjects();
    await mock.saveWorkspace({
      name: "no-orchestrator",
      projectIds: [project!.id],
      homeProjectId: project!.id,
    });
  });
  const switcher = titlebar(page).getByTestId("workspace-switcher-button");
  await expect(switcher).toHaveAttribute("data-workspaces", "1");
  // On a solo thread the window is in no workspace.
  await expect(switcher).toHaveText("Solo");
  await expect(titlebar(page).getByTestId("pane-header")).toBeVisible();
  await titlebar(page).getByTestId("titlebar-overflow").click();
  await expect(page.getByTestId("titlebar-overflow-menu")).toBeVisible();
  await expect(page.getByTestId("menu-workspace")).toHaveCount(0);
  await expect(page.getByTestId("folded-tidy")).toHaveCount(0);
});

test("Tidy up in the title bar asks the orchestrator", async ({ page }) => {
  await start(page);
  const made = await page.evaluate(() => window.gramMock!.simulateOneThread());
  await pressFirstWorkspaceKey(page);
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
  const tidy = await openTidy(page);
  await expect(tidy).toHaveAccessibleName("Tidy up");
  await expect(tidy).not.toHaveAttribute("aria-disabled", "true");
  await tidy.click();
  await expect(page.getByTestId("titlebar-overflow-menu")).toBeHidden();
  // Reopened, it says it asked, and rests: a second press doesn't queue a second sweep.
  const asked = await openTidy(page);
  await expect(asked).toHaveAttribute("data-sent", /^(sent|queued)$/);
  await expect(asked).toHaveText("Asked to tidy up");
  await expect(asked).toHaveAttribute("aria-disabled", "true");
  await asked.click({ force: true });
  await closeMenus(page);
  // The cooldown passes whether the menu is open or not.
  await expect(async () => {
    const again = await openTidy(page);
    try {
      await expect(again).not.toHaveAttribute("data-sent", /.*/, { timeout: 500 });
      await expect(again).not.toHaveAttribute("aria-disabled", "true", { timeout: 500 });
    } finally {
      await closeMenus(page);
    }
  }).toPass({ timeout: 6_000 * slowdown });
  // Its message, once: an ordinary message of the user's in the thread.
  await expect(page.locator('[data-testid="board-request"][data-kind="tidyUp"]')).toHaveCount(1);
});
