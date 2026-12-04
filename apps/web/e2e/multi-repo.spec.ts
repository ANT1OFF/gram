import { expect, test, type Page } from "@playwright/test";

import { openPanelTab } from "./panel-tab";
import { seedTheme } from "./seed-theme";
import { motionDone } from "./settled";
import { shot } from "./shots";
import { openOrchestrator } from "./thread-row";

// A worker across three repositories, on the mock's board scenario: its PR in its own repository
// waits for the PR it follows in the second, and the third has none. The sidebar's chips name the
// repositories, the PR tab lists a section per repository under the merge order, and the Files tab
// has a root per repository. With `GRAM_E2E_SHOTS` set, pictures go to
// e2e/__screenshots__/multi-repo/.

const DIR = "e2e/__screenshots__/multi-repo";

const THEMES = {
  dark: { palette: "neutral-dark", mode: "dark", motion: "off" },
  light: { palette: "neutral", mode: "light", motion: "off" },
} as const;

/**
 * The board, its worker across repositories given a second PR (and `more` beside it in that
 * repository), and that worker in the main view.
 */
const openSpanning = async (page: Page, more = 0) => {
  await page.goto("/t/t-flaky");
  await page.getByTestId("overview-sidebar").waitFor();
  const made = await page.evaluate(async (extra) => {
    const mock = window.gramMock!;
    const board = await mock.simulateOrchestration("board");
    const id = board.inReview;
    const { thread, git } = mock.world.summary(id);
    const followed = thread.boundPr!.dependsOn![0]!;
    const numbers = Array.from({ length: extra + 1 }, (_, i) => followed.number + i);
    mock.world.updateThread(id, {
      extraPrs: numbers.map((number) => ({
        repo: followed.repo,
        number,
        monitor: true,
        reviewMonitor: true,
      })),
      boundPr: {
        ...thread.boundPr!,
        mergeWhenReady: {
          method: "squash",
          allowedBy: "user",
          setAt: Date.now(),
          after: [{ repo: followed.repo, number: followed.number }],
        },
      },
    } as never);
    mock.world.publishGit(id, {
      ...git!,
      extraPrs: numbers.map((number) => ({
        number,
        state: "OPEN",
        url: `https://github.com/${followed.repo}/pull/${number}`,
        title: "Trigger form calls the endpoint",
        isDraft: false,
        checks: "failing",
        failingChecks: { names: ["lint"], readAt: Date.now() },
        headMatches: true,
        aheadOfPr: false,
        baseRef: "main",
        headRef: "feat/mail-trigger",
        additions: 31,
        deletions: 4,
      })),
    });
    return board;
  }, more);
  await openOrchestrator(page, made.orchestratorThreadId);
  return made;
};

async function dragEdge(page: Page, testId: string, dx: number) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 4 });
  await page.mouse.up();
}

/** Its own PR's chip opens the worker in the main view on its PR tab. */
const openPrTab = async (page: Page, threadId: string) => {
  await page
    .locator(
      `[data-testid="overview-pr-chips"][data-thread-id="${threadId}"] [data-testid="overview-pr-chip"]`,
    )
    .first()
    .click();
  await page.waitForURL(new RegExp(`/t/${threadId}$`));
  await expect(page.locator('[data-panel-tab="pr"]')).toHaveAttribute("aria-selected", "true");
};

test("a worker across repositories shows each one's PR and files", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const made = await openSpanning(page);
  // Wide enough for both chips: its own PR's marks fill the default row, the other folding.
  await dragEdge(page, "left-resize", 160);

  // Its chips name the repository beside the number.
  const chips = page.locator(
    `[data-testid="overview-pr-chips"][data-thread-id="${made.inReview}"] [data-testid="overview-pr-chip"]`,
  );
  await expect(chips.first()).toBeAttached();
  await expect(chips.locator("[data-pr-repo]")).toHaveText(["api", "web"]);

  await openPrTab(page, made.inReview);
  const panel = page.getByTestId("right-panel");
  await expect(panel.getByTestId("pr-tab-count")).toHaveText("2");

  const sections = panel.getByTestId("pr-repo");
  await expect(sections).toHaveCount(3);
  await expect(sections.nth(0)).toHaveAttribute("data-repo", "api");
  await expect(sections.nth(1)).toHaveAttribute("data-repo", "web");
  await expect(sections.nth(2)).toContainText("No pull request");
  await expect(panel.getByTestId("pr-merge-order")).toContainText("api #212 waits for web #88");
  await expect(sections.nth(1).locator('[data-line="checks"]')).toContainText("lint failing");

  // Its own PR's header opens the PR tab as one PR has it, and back to the sections.
  await sections.nth(0).getByTestId("pr-repo-open").click();
  await expect(panel.getByTestId("pr-repos-full")).toBeVisible();
  await panel.getByTestId("pr-repos-back").click();
  await expect(sections).toHaveCount(3);

  await openPanelTab(panel, "Files");
  const roots = panel.getByTestId("files-root");
  await expect(roots).toHaveCount(3);
  await expect(roots.nth(1)).toHaveAttribute("data-root", "web");
  await expect(roots.nth(1).getByTestId("files-root-pr")).toHaveAttribute("data-pr", "88");
  await expect(roots.nth(1).getByRole("treeitem", { name: "src", exact: true })).toBeVisible();
  // Each root folds on its own.
  await roots.nth(0).locator("> div").click();
  await expect(roots.nth(0)).toHaveAttribute("aria-expanded", "false");
  await expect(roots.nth(1)).toHaveAttribute("aria-expanded", "true");

  // Filtered, each repository says it has nothing on its own row.
  await panel.getByLabel("Filter files").fill("zzz-none");
  await expect(roots.nth(2)).toContainText("No file names match “zzz-none” in docs");
  await expect(roots.nth(2).getByTestId("files-root-count")).toHaveText("0");
  // A match deep in a repository shows by its path, past the folders the tree opened.
  await panel.getByLabel("Filter files").fill("retry");
  const match = roots.nth(1).getByRole("treeitem", { name: "src/retry.ts", exact: true });
  await match.click();
  await expect(panel.getByTestId("file-preview")).toContainText("export async function retry");
});

/**
 * What of a row's chips runs over another, past its own box, over its title or its age, or past
 * its row's edge; and how many PRs its chips and its "+N" stand for together.
 */
const chipLine = (page: Page, threadId: string) =>
  page.evaluate((id) => {
    const row = document.querySelector(`[data-testid="overview-worker"][data-thread-id="${id}"]`)!;
    const group = document.querySelector(
      `[data-testid="overview-pr-chips"][data-thread-id="${id}"]`,
    )!;
    const boxOf = (selector: string) => row.querySelector(selector)?.getBoundingClientRect();
    const title = boxOf('[data-testid="overview-worker-title"]')!;
    const age = boxOf('[data-testid="overview-worker-age"]');
    const edge = row.getBoundingClientRect().right;
    const parts = [...group.children].map((part) => ({
      name: part.getAttribute("aria-label") ?? part.textContent ?? "",
      box: part.getBoundingClientRect(),
      part,
    }));
    const clashes: string[] = [];
    parts.forEach(({ name, box, part }, i) => {
      if (part.scrollWidth > part.clientWidth + 1) clashes.push(`${name}: runs past its sides`);
      if (box.height > 16.5) clashes.push(`${name}: ${box.height} px tall`);
      // One line: every run of its text shares the same band.
      let lowestTop = -Infinity;
      let highestBottom = Infinity;
      const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      for (let text = walk.nextNode(); text !== null; text = walk.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(text);
        for (const rect of range.getClientRects()) {
          lowestTop = Math.max(lowestTop, rect.top);
          highestBottom = Math.min(highestBottom, rect.bottom);
        }
      }
      if (lowestTop >= highestBottom) clashes.push(`${name}: more than one line`);
      if (box.right > edge + 0.5) clashes.push(`${name}: past the row's edge`);
      if (box.top < title.bottom - 0.5) clashes.push(`${name}: over the title`);
      if (age !== undefined && box.right > age.left + 0.5) clashes.push(`${name}: over the age`);
      const next = parts[i + 1];
      if (next !== undefined && next.box.left < box.right - 0.5) {
        clashes.push(`${name}: under ${next.name}`);
      }
    });
    const chips = group.querySelectorAll('[data-testid="overview-pr-chip"]').length;
    const more = group.querySelector('[data-testid="overview-pr-more"]')?.textContent ?? "+0";
    return { clashes, prs: chips + Number(more.slice(1)) };
  }, threadId);

test("a worker's chips across repositories keep one line and fold what doesn't fit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // Its own PR in one repository and three in another.
  const made = await openSpanning(page, 2);
  const group = page.locator(
    `[data-testid="overview-pr-chips"][data-thread-id="${made.inReview}"]`,
  );
  const chips = group.getByTestId("overview-pr-chip");
  const whole = { clashes: [], prs: 4 };

  // With room, three chips and a count, each naming its repository and keeping its number.
  await dragEdge(page, "left-resize", 400);
  await motionDone(page);
  await expect(chips).toHaveCount(3);
  await expect(group.getByTestId("overview-pr-more")).toHaveText("+1");
  await expect(chips.locator("[data-pr-repo]")).toHaveText(["api", "web", "web"]);
  await expect(chips.locator("[data-pr-number]")).toHaveText(["#212", "#88", "#89"]);
  await expect(chips.nth(1)).toHaveAccessibleName(/\bexample\/web#88\b/);
  await expect.poll(() => chipLine(page, made.inReview)).toEqual(whole);

  // Short of room, chips fold into the count and none runs over the row's age or its edge.
  await dragEdge(page, "left-resize", -1440);
  await motionDone(page);
  await expect.poll(() => chipLine(page, made.inReview)).toEqual(whole);
  for (const width of [80, 80, 80]) {
    await dragEdge(page, "left-resize", width);
    await motionDone(page);
    await expect.poll(() => chipLine(page, made.inReview)).toEqual(whole);
  }
});

for (const mode of ["dark", "light"] as const) {
  test(`pictures of chips across repositories, ${mode}`, async ({ page }) => {
    test.skip(process.env["GRAM_E2E_SHOTS"] === undefined, "pictures only");
    await seedTheme(page, THEMES[mode]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSpanning(page, 2);
    await motionDone(page);
    await shot(page.getByTestId("overview-sidebar"), { path: `${DIR}/${mode}-chips.png` });
    await dragEdge(page, "left-resize", 160);
    await motionDone(page);
    await shot(page.getByTestId("overview-sidebar"), { path: `${DIR}/${mode}-chips-wide.png` });
    await dragEdge(page, "left-resize", -1440);
    await motionDone(page);
    await shot(page.getByTestId("overview-sidebar"), { path: `${DIR}/${mode}-chips-narrow.png` });
    await page
      .getByRole("radiogroup", { name: "View" })
      .getByRole("radio", { name: /^Board\b/ })
      .click();
    await expect(page.getByTestId("rail-board")).toBeVisible();
    await motionDone(page);
    await shot(page, { path: `${DIR}/${mode}-chips-board.png` });
    await page.setViewportSize({ width: 390, height: 844 });
    await motionDone(page);
    await page.getByRole("radio", { name: /^Waiting\b/ }).click();
    await motionDone(page);
    await shot(page, { path: `${DIR}/${mode}-chips-board-phone.png` });
  });

  test(`pictures of a worker across repositories, ${mode}`, async ({ page }) => {
    test.skip(process.env["GRAM_E2E_SHOTS"] === undefined, "pictures only");
    await seedTheme(page, THEMES[mode]);
    await page.setViewportSize({ width: 1440, height: 900 });
    const made = await openSpanning(page);
    await page.getByTestId("left-resize").focus();
    for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
    await motionDone(page);
    await shot(page.getByTestId("overview-sidebar"), { path: `${DIR}/${mode}-sidebar.png` });
    await openPrTab(page, made.inReview);
    await page.mouse.move(800, 10);
    const panel = page.getByTestId("right-panel");
    await motionDone(page);
    await shot(page, { path: `${DIR}/${mode}-pr.png` });
    await openPanelTab(panel, "Files");
    await motionDone(page);
    await shot(page, { path: `${DIR}/${mode}-files.png` });
    await panel.getByLabel("Filter files").fill("retry");
    await motionDone(page);
    await shot(page, { path: `${DIR}/${mode}-files-filter.png` });
    await panel.getByLabel("Filter files").fill("");

    await page.setViewportSize({ width: 390, height: 844 });
    await motionDone(page);
    await shot(page, { path: `${DIR}/${mode}-phone-thread.png` });
    await page.getByTestId("phone-panel-pr").click();
    await motionDone(page);
    await shot(page, { path: `${DIR}/${mode}-phone-pr.png` });
    await panel.locator('[data-panel-tab="files"]').click();
    await motionDone(page);
    await shot(page, { path: `${DIR}/${mode}-phone-files.png` });
  });
}
