import { expect, test, type Page } from "@playwright/test";

import { withActivity } from "./activity";

import { openFeatureOf, openOrchestrator, pressFirstWorkspaceKey, threadRow } from "./thread-row";

test.beforeEach(({ page }) => withActivity(page));

// A feature you can open and act on: its sheet from a worker's row in the
// Work list and from its card in the stream, and its menu. Mock state lives in memory, so every step after
// the seed navigates inside the app; nothing reloads.

const seed = async (page: Page) => {
  await page.goto("/t/t-flaky");
  await page.getByLabel("Message", { exact: true }).waitFor();
};

const open = async (page: Page) => {
  await seed(page);
  const made = await page.evaluate(() => window.gramMock!.simulateAsks());
  await openOrchestrator(page, made.orchestratorThreadId);
  await expect(page.getByTestId("workers-panel")).toBeVisible();
  return made;
};

/** How many workers the workspace's ledger has on a feature. */
const workersOn = (page: Page, workspaceId: string, feature: string) =>
  page.evaluate(
    async ([id, slug]) =>
      (await window.gramMock!.orchestratorLedger(id as never)).features.find(
        (each) => each.feature === slug,
      )?.workers.length ?? 0,
    [workspaceId, feature] as const,
  );
const sheet = (page: Page) => page.getByTestId("feature-sheet");

const pick = async (page: Page, menu: ReturnType<Page["getByTestId"]>, item: string) => {
  await menu.getByTestId("feature-menu").press("Enter");
  await page.getByTestId("feature-menu-popup").getByRole("menuitem", { name: item }).press("Enter");
};

test("a worker's row menu opens its feature's sheet: stations, PRs, workers; Esc closes it", async ({
  page,
}) => {
  const made = await open(page);
  await openFeatureOf(page, made.working);
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).getByRole("heading", { name: "mail-trigger" })).toBeVisible();

  // The counts add up to the feature's workers.
  const chips = await workersOn(page, made.workspaceId, "mail-trigger");
  const counts = await sheet(page)
    .getByTestId("feature-sheet-stations")
    .locator("li")
    .evaluateAll((items) => items.map((item) => Number((item as HTMLElement).dataset["count"])));
  expect(counts).toHaveLength(5);
  expect(counts.reduce((a, b) => a + b, 0)).toBe(chips);
  await expect(sheet(page).getByTestId("feature-sheet-worker")).toHaveCount(chips);
  // The three pushers wait on you.
  await expect(sheet(page).getByTestId("feature-sheet-needs")).toHaveText("3 need you");
  for (const pusher of made.pushers) {
    await expect(
      sheet(page).locator(`[data-testid="feature-sheet-worker"][data-thread-id="${pusher}"]`),
    ).toHaveAttribute("data-tone", "needs");
  }
  await expect(sheet(page).getByTestId("feature-sheet-pr").first()).toBeVisible();

  // Esc closes the sheet and leaves you on the orchestrator.
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await expect(threadRow(page, made.working)).toBeVisible();
});

test("a worker in the sheet opens its worker view", async ({ page }) => {
  const made = await open(page);
  await openFeatureOf(page, made.working);
  await sheet(page)
    .locator(`[data-testid="feature-sheet-worker"][data-thread-id="${made.working}"]`)
    .getByRole("button")
    .click();
  await expect(page).toHaveURL(new RegExp(`/t/${made.working}$`));
  await expect(sheet(page)).toBeHidden();
});

test("the feature menu: Ask about it fills the orchestrator's composer and sends nothing", async ({
  page,
}) => {
  const made = await open(page);
  await openFeatureOf(page, made.working);
  await sheet(page).getByTestId("feature-menu").press("Enter");
  const menu = page.getByTestId("feature-menu-popup");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Ask about it",
    /^(Set stage|Edit plan)…$/,
    "Move to group",
    "Pause",
    "Rename",
    "Archive",
  ]);
  await menu.getByRole("menuitem", { name: "Ask about it" }).press("Enter");

  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
  const composer = page.locator("[data-pane-root]").getByLabel("Message", { exact: true });
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(/^About the feature mail-trigger: /);
  await expect(composer).toHaveValue(new RegExp(`\\[thread ${made.working}\\]`));
  // Nothing was sent: the words wait in the composer.
  await expect(
    page.getByTestId("transcript").getByText("About the feature mail-trigger"),
  ).toHaveCount(0);
});

test("Archive parks a quiet feature's workers; a busy one says why", async ({ page }) => {
  // The One thread scenario: it has finished features beside live ones.
  await seed(page);
  const made = await page.evaluate(() => window.gramMock!.simulateOneThread());
  await pressFirstWorkspaceKey(page);
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
  // mail-trigger's pushers wait on you: archiving would only hide them.
  await openFeatureOf(page, made.asks.pushers[0]);
  await pick(page, sheet(page), "Archive");
  await expect(page.getByText("Couldn't archive mail-trigger")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await expect(threadRow(page, made.asks.pushers[0])).toBeVisible();

  // auth-refresh is merged, with nothing running: its worker is under Done, and Archive parks it.
  const parked = await page.evaluate(async (id) => {
    const ledger = await window.gramMock!.orchestratorLedger(id as never);
    return ledger.features.find((each) => each.feature === "auth-refresh")!.workers[0]!.threadId;
  }, made.workspaceId);
  const done = page.getByTestId("workers-group-done");
  await done.getByRole("button").first().click();
  if (!(await threadRow(page, parked).isVisible()))
    await page.getByTestId("workers-done-more").click();
  await openFeatureOf(page, parked);
  await sheet(page).getByTestId("feature-menu").press("Enter");
  const items = page.getByTestId("feature-menu-popup").getByRole("menuitem");
  await expect(items).toHaveText([
    "Ask about it",
    /^(Set stage|Edit plan)…$/,
    "Move to group",
    "Pause",
    "Rename",
    "Archive",
  ]);
  await items.filter({ hasText: "Archive" }).press("Enter");
  await expect(sheet(page)).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate((id) => window.gramMock!.world.summary(id as never).thread.parked, parked),
    )
    .toBe(true);
});

test("a live feature card's name in the stream opens the same sheet", async ({ page }) => {
  await seed(page);
  const made = await page.evaluate(() => window.gramMock!.simulateOneThread());
  await pressFirstWorkspaceKey(page);
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
  const card = page.getByTestId("feature-card").first();
  await expect(card).toBeVisible();
  const feature = await card.getAttribute("data-feature");
  await card.getByTestId("feature-card-open").click();
  await expect(sheet(page)).toHaveAttribute("data-feature", feature!);
  await expect(sheet(page).getByRole("heading", { name: feature! })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
});

test("Pause stops a feature's running worker and its row and sheet say Paused; Resume lifts it", async ({
  page,
}) => {
  const made = await open(page);
  const running = threadRow(page, made.working).locator("[data-tone]").first();
  await expect(running).toHaveAttribute("data-tone", "working");

  await openFeatureOf(page, made.working);
  await pick(page, sheet(page), "Pause");
  // Its running worker was stopped, and the sheet's menu offers Resume.
  await expect(running).toHaveAttribute("data-tone", "idle");
  await expect(sheet(page).getByTestId("feature-sheet-paused")).toHaveText("Paused");
  await sheet(page).getByTestId("feature-menu").press("Enter");
  await expect(page.getByTestId("feature-menu-popup").getByRole("menuitem")).toHaveText([
    "Ask about it",
    /^(Set stage|Edit plan)…$/,
    "Move to group",
    "Resume",
    "Rename",
    "Archive",
  ]);
  await page
    .getByTestId("feature-menu-popup")
    .getByRole("menuitem", { name: "Resume" })
    .press("Enter");
  await expect(sheet(page).getByTestId("feature-sheet-paused")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
});

test("Rename gives a feature its new slug in its sheet and on its workers; a taken name is refused", async ({
  page,
}) => {
  const made = await open(page);
  const workers = await workersOn(page, made.workspaceId, "mail-trigger");
  const others = await page.evaluate(
    async (id) =>
      (await window.gramMock!.orchestratorLedger(id as never)).features.map((each) => each.feature),
    made.workspaceId,
  );
  const taken = others.find((feature) => feature !== "mail-trigger")!;

  // From the sheet: the name another feature has is refused, and nothing moves.
  await openFeatureOf(page, made.working);
  await pick(page, sheet(page), "Rename");
  const dialog = page.getByTestId("feature-rename-dialog");
  const name = dialog.getByLabel("Feature name");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("mail-trigger");
  await name.fill(taken);
  await name.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText(`A feature called ${taken} exists already`);
  expect(await workersOn(page, made.workspaceId, "mail-trigger")).toBe(workers);

  // A name with spaces and capitals becomes a slug; the sheet follows it.
  await name.fill("Mail Inbound");
  await name.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(sheet(page)).toHaveAttribute("data-feature", "mail-inbound");
  await expect(sheet(page).getByRole("heading", { name: "mail-inbound" })).toBeVisible();
  await expect(sheet(page).getByTestId("feature-sheet-worker")).toHaveCount(workers);
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await openFeatureOf(page, made.working);
  await expect(sheet(page)).toHaveAttribute("data-feature", "mail-inbound");
  expect(await workersOn(page, made.workspaceId, "mail-trigger")).toBe(0);
});

test("the sheet's steps set a feature's stage as the user, and Set stage… writes a plan", async ({
  page,
}) => {
  const made = await open(page);
  await page.evaluate(
    (id) =>
      window.gramMock!.setOrchestratorStage(id, {
        feature: "mail-trigger",
        plan: ["contract", "build", "rollout"],
        stage: "build",
        note: "Contract agreed with the payments team.",
      }),
    made.workspaceId,
  );
  const stage = () =>
    page.evaluate(
      async (id) =>
        (await window.gramMock!.listWorkspaces()).find((w) => w.workspace.id === id)?.stages?.[
          "mail-trigger"
        ]?.stage,
      made.workspaceId,
    );
  await openFeatureOf(page, made.working);
  await sheet(page).getByRole("button", { name: "rollout (upcoming)" }).click();
  await expect.poll(stage).toBe("rollout");

  await pick(page, sheet(page), "Edit plan…");
  const editor = sheet(page).getByTestId("stage-editor");
  await expect(editor).toBeVisible();
  await editor.getByRole("textbox").first().fill("waiting on the API team");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toHaveCount(0);
  await expect(sheet(page).getByTestId("stage-stepper")).toContainText("waiting on the API team");
});

test("the sheet's menu moves a feature to a new group and out of it again", async ({ page }) => {
  const made = await open(page);
  await openFeatureOf(page, made.working);
  const group = () =>
    page.evaluate(
      async (id) =>
        (await window.gramMock!.orchestratorLedger(id as never)).features.find(
          (each) => each.feature === "mail-trigger",
        )?.group,
      made.workspaceId,
    );
  // The submenu opens from the keyboard too.
  await sheet(page).getByTestId("feature-menu").press("Enter");
  await page.getByTestId("feature-menu-group").focus();
  await page.keyboard.press("ArrowRight");
  const groups = page.getByTestId("feature-group-menu");
  await expect(groups).toBeVisible();
  await groups.getByRole("menuitem", { name: "New group…" }).click();
  const dialog = page.getByTestId("feature-new-group-dialog");
  await dialog.getByRole("textbox", { name: "Group name" }).fill("Paging Rollout");
  await dialog.getByRole("button", { name: "Move to paging-rollout" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(group).toBe("paging-rollout");

  await sheet(page).getByTestId("feature-menu").press("Enter");
  await page.getByTestId("feature-menu-group").click();
  await groups.getByRole("menuitem", { name: "Remove from paging-rollout" }).click();
  await expect.poll(group).toBeUndefined();
});
