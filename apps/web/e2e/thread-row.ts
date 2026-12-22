import { expect, type Page } from "@playwright/test";

/**
 * A thread's row: a solo thread's in the overview under Solo threads (a parked one once its Parked
 * line is open), a worker's in the Work list beside its orchestrator. A click opens a solo thread,
 * and a worker beside the chat; a right-click its menu, and it drags onto a grid pane.
 */
export const threadRow = (page: Page, threadId: string) =>
  page.locator(
    `:is([data-testid="overview-sidebar"] [data-testid="overview-solo"], [data-testid="workers-panel-row"])[data-thread-id="${threadId}"]`,
  );

/**
 * Opens a worker in the main view, in its orchestrator's place: ⌘ held on its row. Finished work
 * is in the Work list's Done, folded until it is opened.
 */
export async function openWorkerFull(page: Page, threadId: string): Promise<void> {
  const done = page.locator('[data-testid="workers-group-done"] [aria-expanded]');
  await expect(threadRow(page, threadId).or(done).first()).toBeVisible();
  if (!(await threadRow(page, threadId).isVisible())) await done.first().click();
  await threadRow(page, threadId).click({ modifiers: ["ControlOrMeta"] });
  await page.waitForURL(new RegExp(`/t/${threadId}$`));
}

/**
 * Opens a workspace's orchestrator from its row in the overview, as a user would: by the
 * orchestrator's thread id, which is what the mock's scenarios return. Nothing reloads, so a
 * scenario seeded in memory stays. The row's own button is the one without a test id: what is at
 * work there has its line under it.
 */
export async function openOrchestrator(page: Page, orchestratorThreadId: string): Promise<void> {
  const workspaceId = await page.evaluate(
    async (id) =>
      (await window.gramMock!.listWorkspaces()).find(
        (state) => state.workspace.orchestratorThreadId === id,
      )?.workspace.id,
    orchestratorThreadId,
  );
  if (workspaceId === undefined) throw new Error(`no workspace has ${orchestratorThreadId}`);
  await page
    .locator(
      `[data-testid="overview-workspace"][data-workspace-id="${workspaceId}"] [data-testid="overview-workspace-row"]`,
    )
    .click();
  await page.waitForURL(new RegExp(`/t/${orchestratorThreadId}$`));
}

/**
 * ⌘1 straight after a scenario seeds the first workspace: once the window knows it, as the title
 * bar's switcher naming it rather than Threads shows. Pressed sooner, it finds no workspace and
 * goes nowhere.
 */
export async function pressFirstWorkspaceKey(page: Page): Promise<void> {
  // Once a workspace is listed, ⌘1 has one to go to. On a solo thread the switcher says Solo
  // whether or not there are any, so its name can't say.
  await expect(page.getByTestId("workspace-switcher-button")).not.toHaveAttribute(
    "data-workspaces",
    "0",
  );
  await page.keyboard.press("ControlOrMeta+1");
}

/**
 * From a worker, up to its orchestrator by the title bar's switcher beside its crumbs, which names
 * the workspace: its current workspace's line goes to that workspace's orchestrator.
 */
export async function upToOrchestrator(page: Page, orchestratorThreadId: string): Promise<void> {
  await page.getByTestId("workspace-switcher-button").click();
  await page.getByTestId("workspace-switcher").locator('[aria-current="true"]').click();
  await page.waitForURL(new RegExp(`/t/${orchestratorThreadId}$`));
}

/** Opens the sheet of a worker's feature, from its row's menu. */
export async function openFeatureOf(page: Page, threadId: string): Promise<void> {
  await threadRow(page, threadId).click({ button: "right" });
  await page
    .getByRole("menuitem", { name: /^Open \S+$/ })
    .first()
    .click();
  await expect(page.getByTestId("feature-sheet")).toBeVisible();
}
