import { expect, test, type Page } from "@playwright/test";

import { openOrchestrator } from "./thread-row";

// The line over the orchestrator's chat and its quiet stream, over the realistic scenario: the line
// says only what nothing else does (Since you left), the chat leaves out digests and the replies to
// those that changed nothing for the user, and Show activity (or finding such a reply) brings them.

/** The realistic "Gram" orchestrator, opened from the overview; what the scenario made. */
const openRealistic = async (page: Page) => {
  await page.addInitScript(() => sessionStorage.setItem("gram.mock.orchestration", "realistic"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.getByTestId("app-shell").waitFor();
  const made = await page.evaluate(async () => {
    const started = await window.gramMock!.startedRealistic();
    if (started === undefined)
      throw new Error("the mock did not start with the realistic scenario");
    return started;
  });
  await page
    .locator(`[data-testid="overview-workspace"][data-workspace-id="${made.workspaceId}"]`)
    .waitFor();
  await openOrchestrator(page, made.orchestratorThreadId);
  await page.getByLabel("Message", { exact: true }).waitFor();
  await expect(page.getByTestId("status-header")).toBeVisible();
  return made;
};

/** Show activity, from the title bar's "…" under View, where the window's view options are. */
const activityItem = async (page: Page) => {
  await page.getByTestId("titlebar-overflow").click();
  await page.getByTestId("menu-view").click();
  const item = page.getByTestId("menu-activity");
  await expect(item).toBeVisible();
  return item;
};

/** Turns Show activity over; one toggle, the menu closes on it. */
const toggleActivity = async (page: Page) => {
  await (await activityItem(page)).click();
  await expect(page.getByTestId("titlebar-overflow-menu")).toHaveCount(0);
};

/** Closes the title bar's menu from its View submenu: the submenu first, then the menu. */
const closeMenu = async (page: Page) => {
  await page.keyboard.press("Escape");
  if ((await page.getByTestId("titlebar-overflow-menu").count()) > 0)
    await page.keyboard.press("Escape");
  await expect(page.getByTestId("titlebar-overflow-menu")).toHaveCount(0);
};

test("the line over the chat says only Since you left; the counts are the Work list's", async ({
  page,
}) => {
  const made = await openRealistic(page);
  const header = page.getByTestId("status-header");
  // No running, review or merged counts: the Work list says them. No switch either:
  // Show activity is a view option in the "…".
  for (const gone of ["status-running", "status-review", "status-merged", "status-all-activity"])
    await expect(page.getByTestId(gone)).toHaveCount(0);
  await expect(header).toHaveText(/^\s*Since you left\s*2 merged\s*$/);

  // Nothing in Gram waits on the user: the ask is billing-api's and the error a solo thread's.
  // The line doesn't repeat it: the sidebar's pill is the one count across every workspace,
  // with here and elsewhere on its hover, and each workspace's line its own share.
  await expect(header.getByTestId("status-waiting")).toHaveCount(0);
  await expect(header).not.toContainText("need you");
  const pill = page.getByTestId("overview-needs-you");
  await expect(pill).toHaveAttribute("data-count", "2");
  await expect(pill).toHaveAttribute("title", /\nHere \(Gram\): nothing needs you\n/);
  await expect(pill).toHaveAttribute("title", /\nbilling-api: 1 question/);
  await expect(pill).toHaveAttribute("title", /\nThreads outside a workspace: 1 error/);
  const gram = page.locator(
    `[data-testid="overview-workspace"][data-workspace-id="${made.workspaceId}"]`,
  );
  await expect(gram).toHaveAttribute("data-asks", "0");
  // The pill is the one way in: the title bar has no Inbox button beside it.
  await expect(page.getByTestId("inbox-button")).toHaveCount(0);
  // The pill opens the Inbox on the newest ask elsewhere, not on the error listed first.
  await pill.click();
  await expect(page.getByTestId("inbox")).toBeVisible();
  await expect(page.getByTestId("inbox-detail")).toContainText("refund webhook");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("inbox")).toBeHidden();

  // The menu's item is unchecked until it is turned on.
  await expect(await activityItem(page)).toHaveAttribute("aria-checked", "false");
  await closeMenu(page);
});

test("the chat is only what is meant for the reader until its activity is shown, and again after", async ({
  page,
}) => {
  await openRealistic(page);
  await page.evaluate(() => window.gramMock!.simulateDigestStream());
  const transcript = page.getByTestId("transcript");
  const updates = transcript.getByTestId("update-block");
  // The reply to the merge stands in the chat; the digests are left out.
  await expect(transcript.getByText("Search in Settings is on main.")).toBeVisible();
  const nothingNew = transcript.getByText("Still building, 12 minutes in with no failures.");
  await expect(updates).toHaveCount(0);
  await expect(nothingNew).toHaveCount(0);
  await toggleActivity(page);
  await expect(updates.first()).toBeVisible();
  await expect(nothingNew).toBeVisible();
  await toggleActivity(page);
  await expect(updates).toHaveCount(0);
  await expect(nothingNew).toHaveCount(0);
  await expect(transcript.getByText("Search in Settings is on main.")).toBeVisible();
});

test("finding a reply far back lands on it", async ({ page }) => {
  await openRealistic(page);
  await page.evaluate(() => window.gramMock!.simulateDigestStream());
  await expect(page.getByText("Search in Settings is on main.")).toBeVisible();
  await page.getByLabel("Message", { exact: true }).click();
  await page.keyboard.press("ControlOrMeta+f");
  await page.getByLabel("Find in thread").fill("Clippy passed");
  await page.getByLabel("Find in thread").press("Enter");
  await expect(
    page.getByTestId("transcript").getByText(/Clippy passed about 19 minutes/),
  ).toBeInViewport();
  // It was left out of the clean chat, so finding it turned the activity on.
  await expect(await activityItem(page)).toHaveAttribute("aria-checked", "true");
});

test.describe(() => {
  // The pinned clock below is midday in this zone, whatever the machine's.
  test.use({ timezoneId: "UTC" });
  test("one line above the chat: Since you left on request, gone once dismissed", async ({
    page,
  }) => {
    // You left 12 minutes before the page loads: just after midnight that was the day before, which
    // the range dates. At midday it is the same day, two bare clocks.
    await page.clock.setFixedTime(new Date("2026-11-07T12:00:00Z"));
    const made = await openRealistic(page);
    const header = page.getByTestId("status-header");
    // Since you left is the line's one fold, as low as the row it sits in.
    const since = header.getByTestId("since-you-left");
    await expect(since).toBeVisible();
    await expect(since.getByTestId("since-merged")).toHaveText("2 merged");
    const box = await header.boundingBox();
    expect(box?.height ?? 0).toBeLessThanOrEqual(40);
    // The usage meter is the title bar's alone.
    await expect(header.getByTestId("status-limit")).toHaveCount(0);

    // The time range and each PR on request.
    await since.getByTestId("since-you-left-open").click();
    const detail = page.getByTestId("since-you-left-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toContainText(/Since you left\s*\d{2}:\d{2} to \d{2}:\d{2}/);
    await expect(detail.getByTestId("since-merged-detail")).toContainText("2 merged:");
    await page.keyboard.press("Escape");
    await expect(detail).toBeHidden();

    // One fold on the line, no × beside it: Dismiss is in what it opens.
    await expect(since.getByRole("button")).toHaveCount(1);
    // Dismissed, it stays gone for that absence, even as the view opens again, and with nothing
    // left to say the line goes too: no empty band over the chat.
    await since.getByTestId("since-you-left-open").click();
    await detail.getByRole("button", { name: "Dismiss Since you left" }).click();
    await expect(page.getByTestId("since-you-left")).toHaveCount(0);
    await expect(page.getByTestId("status-header")).toBeHidden();
    await page.getByTestId("overview-needs-you").click();
    await page.keyboard.press("Escape");
    await openOrchestrator(page, made.orchestratorThreadId);
    await page.getByLabel("Message", { exact: true }).waitFor();
    await expect(page.getByTestId("status-header")).toBeHidden();
    await expect(page.getByTestId("since-you-left")).toHaveCount(0);
  });
});
