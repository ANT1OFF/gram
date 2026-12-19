import { expect, test, type Page } from "@playwright/test";
import { openOrchestrator, threadRow } from "./thread-row";

// The Board view as feature lines, wired to the Inbox and the threads. How a line draws its
// workers, stations, needs mark and summary is `src/views/board-grid.test.tsx`'s; which workers
// and stations a line has is `rail-model.test.ts`'s. Mock state lives in memory, so every step
// after the seed navigates inside the app; nothing reloads.

const pickBoard = (page: Page) =>
  page
    .getByRole("radiogroup", { name: "View" })
    .getByRole("radio", { name: /^Board\b/ })
    .click();

const start = async (page: Page) => {
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateAsks());
  await openOrchestrator(page, made.orchestratorThreadId);
  await pickBoard(page);
  await expect(page.getByTestId("rail-board")).toBeVisible();
  return made;
};

const board = (page: Page) => page.getByTestId("rail-board");
const chip = (page: Page, threadId: string) =>
  board(page).locator(`[data-testid="rail-worker"][data-thread-id="${threadId}"]`);

test("the Board's chip opens the Inbox, an answer there clears it everywhere, and a worker's name opens it", async ({
  page,
}) => {
  const made = await start(page);
  // No dock below the lines: the header's chip is the Board's one way to what waits on you.
  await expect(board(page).getByTestId("ask-stack")).toHaveCount(0);
  const waiting = page.getByTestId("rail-waiting-chip");
  const before = Number(await waiting.getAttribute("data-count"));
  await waiting.click();
  const push = page.getByTestId("inbox-item").filter({ hasText: "feat/mail-trigger" });
  await push.click();
  // Approvals show the exact command.
  const ask = page.getByTestId("inbox-detail").getByTestId("ask-item");
  await expect(ask).toContainText("git push -u origin feat/mail-trigger");
  await ask.getByRole("button", { name: /^Allow/ }).click();
  await expect(push).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(waiting).toHaveAttribute("data-count", String(before - 1));
  await expect(chip(page, made.pushers[0])).not.toHaveAttribute("data-tone", "needs");

  // Back in Chat, the workspace's line in the sidebar has lost it too.
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-testid="overview-workspace"][data-current]')).toHaveAttribute(
    "data-asks",
    String(before - 1),
  );

  // A worker's name on the Board opens its thread, in Chat.
  await pickBoard(page);
  await chip(page, made.working).getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(`/t/${made.working}$`));
  await expect(page.getByTestId("view-board")).toBeHidden();
});

test("a worker job shows live progress on the board and its tail and exit in the thread", async ({
  page,
}, testInfo) => {
  const now = Date.now();
  await page.clock.setFixedTime(new Date(now));
  const made = await start(page);
  const workerId = made.working;
  const seedJob = {
    id: "tests",
    label: "nextest",
    host: "cachyos",
    startedAt: now - 22 * 60_000,
    expectedMinutes: 40,
    state: "running" as const,
    tail: "Building tests\n31 of 48 passed",
  };
  await page.evaluate(
    ({ id, job }) => {
      const mock = window.gramMock!;
      mock.simulateStatus(id, "idle");
      mock.world.updateThread(id, {
        jobs: [
          { ...job, id: "setup", state: "exited", code: 0, endedAt: job.startedAt, tail: "Ready" },
          job,
        ],
      });
    },
    { id: workerId, job: seedJob },
  );
  const row = chip(page, workerId);
  await expect(row.getByTestId("board-job")).toContainText(
    "nextest running on cachyos · 22 of ~40 min",
  );
  await expect(row).toContainText("31 of 48 passed");
  await page.screenshot({ path: testInfo.outputPath("job-board.png") });
  await row.getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(`/t/${workerId}$`));
  const card = page.locator('[data-job-id="tests"]');
  await expect(card).toContainText("22 of ~40 min");
  await page.locator('[data-job-id="setup"]').click();
  const panel = page.getByTestId("worker-jobs");
  await expect(panel.locator("pre")).toHaveText("Ready");
  await card.press("Enter");
  await expect(page.locator('[data-panel-tab="jobs"]')).toHaveAttribute("aria-selected", "true");
  await expect(panel).toContainText("22 of ~40 min");
  await expect(panel).toContainText("31 of 48 passed");
  await expect(panel.locator("details[open] summary")).toBeFocused();
  await expect(panel.locator("pre")).toContainText("Building tests");
  await page.evaluate(
    ({ id, job }) =>
      window.gramMock!.world.updateThread(id, {
        jobs: [{ ...job, tail: "Building tests\n".repeat(60) + "42 of 48 passed" }],
      }),
    { id: workerId, job: seedJob },
  );
  await expect(panel.locator("pre")).toContainText("42 of 48 passed");
  await expect
    .poll(() =>
      panel
        .locator("pre")
        .evaluate(
          (el) =>
            el.scrollHeight > el.clientHeight &&
            el.scrollHeight - el.clientHeight - el.scrollTop < 1,
        ),
    )
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath("job-thread.png") });
  await page.evaluate(
    ({ id, job }) =>
      window.gramMock!.world.updateThread(id, {
        jobs: [
          {
            ...job,
            state: "exited",
            code: 7,
            endedAt: job.startedAt + 40 * 60_000,
            tail: "FAIL src/example.test.ts",
          },
        ],
      }),
    { id: workerId, job: seedJob },
  );
  await expect(panel).toContainText("nextest");
  await expect(panel).toContainText("cachyos");
  await expect(panel).toContainText("Failed (7)");
  await expect(card).toContainText("Failed (7)");
  await expect(panel).toContainText("40 of ~40 min");
  await expect(panel.locator("pre")).toContainText("FAIL src/example.test.ts");
});

test("a queued worker names the worker ahead on the Board and thread until granted", async ({
  page,
}, testInfo) => {
  const { working, pushers } = await start(page);
  await page.evaluate(
    ({ id, owner }) => {
      const mock = window.gramMock!;
      mock.simulateStatus(id, "idle");
      mock.world.updateThread(owner, { title: "Build mail" });
      mock.world.updateThread(id, { lockWaits: [{ name: "build", behind: owner }] });
    },
    { id: working, owner: pushers[0] },
  );
  const row = chip(page, working);
  await expect(row.getByTestId("board-job")).toContainText("build queued behind Build mail");
  await expect(row).toHaveAttribute("data-tone", "waiting");
  await page.screenshot({ path: testInfo.outputPath("lock-board.png") });
  await row.getByRole("button").click();
  await expect(page.getByTestId("worker-locks")).toContainText("build queued behind Build mail");
  await page.evaluate((id) => window.gramMock!.world.updateThread(id, { lockWaits: [] }), working);
  await expect(page.getByTestId("worker-locks")).toHaveCount(0);
});
