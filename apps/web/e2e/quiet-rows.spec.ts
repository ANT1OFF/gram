import { expect, test, type Page } from "@playwright/test";

import { withActivity } from "./activity";

import { openWorkerFull, openOrchestrator } from "./thread-row";

test.beforeEach(({ page }) => withActivity(page));

// The orchestrator's stream over the realistic scenario with its activity shown: a merged feature is
// a flat line, never a boxed card. Then the transcript's own ends: "Jump to
// latest" only with something below the view, and a files card's actions inside its edge.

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
  return made;
};

test("merged features are flat lines, never boxed", async ({ page }) => {
  await openRealistic(page);
  const transcript = page.getByTestId("transcript");
  // The morning's merges sit at the top of the page, under the first reply.
  await transcript.evaluate((el) => {
    el.scrollTop = 0;
  });
  const lines = transcript.locator('[data-testid="feature-card"][data-flat="true"]');
  await expect(lines.first()).toBeVisible();
  expect(await lines.count()).toBeGreaterThan(3);
  // Each a line of meta with its PR chip: no border, no shadow, no box.
  const first = lines.first();
  await expect(first.getByTestId("pr-chip")).toBeVisible();
  await expect(first.getByTestId("worker-link")).toBeVisible();
  const box = await first.evaluate((el) => {
    const style = getComputedStyle(el);
    return { border: style.borderTopWidth, shadow: style.boxShadow };
  });
  expect(box).toEqual({ border: "0px", shadow: "none" });
  // A live feature keeps its card.
  await expect(page.locator('[data-testid="feature-card"]:not([data-flat])').first()).toBeVisible();
});

test("a feature with nothing to report is one line, and one that waits keeps its card", async ({
  page,
}) => {
  await openRealistic(page);
  // The morning's three workers at work, each alone on its feature with no PR yet: a line each,
  // its worker and what the worker does, with no box and no stage line. The feature's name isn't
  // written beside the worker's title, which says the same; its sheet is the line's last button.
  const calm = page.locator('[data-testid="feature-card"][data-calm="true"]');
  await expect(calm).toHaveCount(3);
  const first = calm.first();
  await expect(first.getByTestId("worker-link")).toBeVisible();
  const feature = await first.getAttribute("data-feature");
  await expect(first).not.toContainText(feature!);
  await expect(first.getByTestId("feature-card-open")).toHaveAccessibleName(
    `Open feature ${feature}`,
  );
  await expect(first.getByTestId("feature-card-now")).not.toBeEmpty();
  await expect(first.getByTestId("feature-card-stations")).toHaveCount(0);
  expect(await first.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("0px");
  // The one waiting on its PR's checks has something to say: its card, with its PR.
  const waiting = page
    .locator('[data-testid="feature-card"]:not([data-flat]):not([data-calm])')
    .filter({ has: page.getByTestId("pr-chip") });
  await expect(waiting.first()).toBeVisible();
  expect(await waiting.first().evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("1px");
});

test("Jump to latest shows only with something below the view", async ({ page }) => {
  const made = await openRealistic(page);
  await openWorkerFull(page, made.searchWorker);
  await page.waitForURL(new RegExp(`/t/${made.searchWorker}$`));
  const card = page.getByTestId("turn-files-card");
  await expect(card).toContainText("3 files changed");
  const jump = page.getByRole("button", { name: "Jump to latest", exact: true });
  // A press in the transcript pauses following, so what was pressed stays put; at the bottom
  // there is nothing to jump to.
  await page.getByTestId("turn-fold").first().click();
  await card.scrollIntoViewIfNeeded();
  const transcript = page.getByTestId("transcript");
  await transcript.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect
    .poll(() => transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBe(0);
  await expect(jump).toHaveCount(0);
  // Read back up, and it offers the way down again.
  await transcript.hover();
  await page.mouse.wheel(0, -400);
  await expect(jump).toHaveCount(1);
  await jump.click();
  await expect(jump).toHaveCount(0);
});

test("a key that works a control at the end leaves no Jump to latest", async ({ page }) => {
  const made = await openRealistic(page);
  await openWorkerFull(page, made.searchWorker);
  const transcript = page.getByTestId("transcript");
  const toggle = page.getByTestId("turn-fold").last();
  await expect(toggle).toBeVisible();
  const gap = () => transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect.poll(gap).toBe(0);
  const jump = page.getByRole("button", { name: "Jump to latest", exact: true });
  // Space opens the turn and closes it again: a control worked, not the reader scrolling away.
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.poll(gap).toBe(0);
  await expect(jump).toHaveCount(0);
});

test("a files card keeps its actions inside its edge in a narrow pane", async ({ page }) => {
  await page.addInitScript(() => {
    const key = "gram.mock.settings";
    const settings = JSON.parse(sessionStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    sessionStorage.setItem(
      key,
      JSON.stringify({
        ...settings,
        panel: { open: false },
        layout: {
          grid: {
            preset: "3c",
            panes: ["t-plan", "t-question", "t-deps"],
            colFr: [0.425, 0.425, 0.15],
            focused: 2,
          },
        },
      }),
    );
  });
  await page.setViewportSize({ width: 1728, height: 1095 });
  await page.goto("/t/t-deps");
  await expect(page.getByTestId("pane")).toHaveCount(3);
  const pane = page.locator('[data-testid="pane"][data-thread-id="t-deps"]');
  const card = pane.getByTestId("turn-files-card");
  await expect(card).toBeVisible();
  const edge = await card.boundingBox();
  for (const action of ["turn-undo", "turn-view-changes"]) {
    const box = await card.getByTestId(action).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(edge!.x + edge!.width);
  }
});
