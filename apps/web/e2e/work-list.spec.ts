import { devices, expect, test, type Page } from "@playwright/test";

import { steady } from "./settled";
import { openOrchestrator, openWorkerFull, threadRow } from "./thread-row";

// The day's loop on an orchestrator: its chat, the Work list beside it, a piece of work opened for
// review, and Ship. Over the realistic scenario unless a test seeds another; mock state lives in
// the page, so nothing reloads but where a test says so.

const { defaultBrowserType: _browser, ...PHONE } = devices["iPhone 13"];

const realistic = async (page: Page, { ready = true } = {}) => {
  await page.addInitScript(() => sessionStorage.setItem("gram.mock.orchestration", "realistic"));
  await page.goto("/");
  await page.getByTestId("app-shell").waitFor();
  const made = await page.evaluate(async (green) => {
    const mock = window.gramMock!;
    const started = await mock.startedRealistic();
    if (started === undefined) throw new Error("the mock did not start the realistic scenario");
    if (green) {
      mock.simulateReadyPrs([
        { threadId: started.searchWorker, number: 142 },
        { threadId: started.running[0]!.threadId, number: 143 },
      ]);
    }
    return started;
  }, ready);
  return made;
};

const list = (page: Page) => page.getByTestId("workers-panel");
const group = (page: Page, id: string) => list(page).getByTestId(`workers-group-${id}`);
const rows = (page: Page, id: string) => group(page, id).getByTestId("workers-panel-row");
const pane = (page: Page) => page.getByTestId("beside-dock");
const ship = (page: Page) => page.getByTestId("shell-titlebar").getByTestId("ship");
const sheet = (page: Page) => page.getByTestId("ship-sheet");
const focusedId = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute("data-thread-id") ?? "");
const prState = (page: Page, threadId: string) =>
  page.evaluate((id) => window.gramMock!.world.summary(id as never).git?.pr?.state, threadId);

test("work goes from To review to shipped without leaving the orchestrator, by the keys alone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1680, height: 1000 });
  const made = await realistic(page);
  await openOrchestrator(page, made.orchestratorThreadId);

  // The list is there on arrival, what waits on the person first, and nothing ready to ship.
  await expect(rows(page, "review")).toHaveCount(2);
  await expect(ship(page)).toHaveCount(0);
  const first = (await rows(page, "review").first().getAttribute("data-thread-id"))!;
  const second = (await rows(page, "review").nth(1).getAttribute("data-thread-id"))!;

  // ⌘J puts the keys in it; J and K walk it; ⏎ opens one on its changes, at an address of its own.
  await page.keyboard.press("ControlOrMeta+j");
  await expect.poll(() => focusedId(page)).not.toBe("");
  await rows(page, "review").first().focus();
  await page.keyboard.press("j");
  await expect.poll(() => focusedId(page)).toBe(second);
  await page.keyboard.press("k");
  await expect.poll(() => focusedId(page)).toBe(first);
  await page.keyboard.press("Enter");
  await expect(pane(page)).toHaveAttribute("data-thread-id", first);
  await expect(pane(page).getByTestId("beside-tab-changes")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}\\?work=${first}$`));

  // A says it looks good and goes on to the next one; R asks that one for changes instead.
  await page.keyboard.press("a");
  await expect(pane(page)).toHaveAttribute("data-thread-id", second);
  await page.keyboard.press("r");
  await expect(pane(page).getByLabel("Message", { exact: true })).toBeFocused();
  // Esc with nothing typed goes back to the list.
  await page.keyboard.press("Escape");
  await expect(pane(page)).toHaveCount(0);
  await expect(rows(page, "review")).toHaveCount(1);
  await expect(rows(page, "ship")).toHaveAttribute("data-thread-id", first);

  // One button for what looks good; S opens it, and the one nobody looked at stays unticked.
  await expect(ship(page)).toHaveText("Ship 1");
  await page.keyboard.press("s");
  await expect(sheet(page).getByTestId("ship-row")).toHaveCount(2);
  await expect(sheet(page).getByRole("checkbox", { checked: true })).toHaveCount(1);
  await expect(sheet(page).getByTestId("ship-where")).toContainText("Merges into main");
  await sheet(page).getByTestId("ship-after").fill("Deploy, then check sign-in");
  await sheet(page).getByTestId("ship-go").click();
  await expect.poll(() => prState(page, first)).toBe("MERGED");
  expect(await prState(page, second)).toBe("OPEN");
  await sheet(page).getByTestId("ship-done").click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(ship(page)).toHaveCount(0);

  // The orchestrator is told what went and what to do next.
  await expect(
    page.getByTestId("message-user").filter({ hasText: "Deploy, then check sign-in" }),
  ).toHaveCount(1);
});

test("an open piece of work has an address: Back closes it, and Looks good can be taken back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1680, height: 1000 });
  const made = await realistic(page);
  await openOrchestrator(page, made.orchestratorThreadId);
  await threadRow(page, made.searchWorker).click();
  await expect(page).toHaveURL(new RegExp(`work=${made.searchWorker}$`));
  await page.goBack();
  await expect(pane(page)).toHaveCount(0);
  await expect(list(page)).toBeVisible();
  await page.goForward();
  await expect(pane(page)).toHaveAttribute("data-thread-id", made.searchWorker);

  const good = pane(page).getByTestId("work-looks-good");
  await good.click();
  await threadRow(page, made.searchWorker)
    .or(pane(page).getByTestId("beside-back"))
    .first()
    .click();
  await expect(rows(page, "ship")).toHaveCount(1);
  await rows(page, "ship").click();
  await good.click();
  await pane(page).getByTestId("beside-back").click();
  await expect(rows(page, "ship")).toHaveCount(0);
  await expect(rows(page, "review")).toHaveCount(2);
});

test("a new push after Looks good puts the work back in To review", async ({ page }) => {
  const made = await realistic(page);
  await page.setViewportSize({ width: 1680, height: 1000 });
  await openOrchestrator(page, made.orchestratorThreadId);
  await threadRow(page, made.searchWorker).click();
  await pane(page).getByTestId("work-looks-good").click();
  await expect(ship(page)).toHaveText("Ship 1");
  await page.evaluate((id) => {
    const mock = window.gramMock!;
    const git = mock.world.summary(id).git!;
    mock.world.publishGit(id, {
      ...git,
      pr: { ...git.pr!, headRefOid: "f".repeat(40) },
    });
  }, made.searchWorker);
  await expect(ship(page)).toHaveCount(0);
});

test("a worker's question is answered from its row, with Undo at hand", async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 1000 });
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateAsks());
  await openOrchestrator(page, made.orchestratorThreadId);
  const asking = threadRow(page, made.choosing);
  await expect(group(page, "needs")).toContainText(/Needs you/);
  // Each choice explains itself there, so its row doesn't offer them bare: the person sees all of
  // what they agree to, or opens it.
  const answers = group(page, "needs").getByTestId("work-answer");
  await expect(asking).toBeVisible();
  await expect(answers).toHaveCount(0);
  await page.evaluate((id) => {
    window.gramMock!.simulateRequest(id, {
      kind: "question",
      id: "r-bare" as never,
      toolUseId: "toolu_bare",
      questions: [
        {
          question: "Which queue does it read from?",
          header: "Queue",
          multiSelect: false,
          options: [{ label: "Mail" }, { label: "Jobs" }],
        },
      ],
    } as never);
  }, made.working);
  await expect(answers).toHaveText(["Mail", "Jobs"]);
  await answers.last().click();
  await expect(page.getByTestId("inbox-line-undo")).toContainText("Jobs");
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) => window.gramMock!.world.summary(id as never).pendingRequests.length,
          made.working as string,
        ),
      { timeout: 15_000 },
    )
    .toBe(0);
});

test("a row follows its worker's job and what it is queued behind", async ({ page }, testInfo) => {
  const now = Date.now();
  await page.clock.setFixedTime(new Date(now));
  await page.setViewportSize({ width: 1680, height: 1000 });
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateAsks());
  await openOrchestrator(page, made.orchestratorThreadId);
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
  const doing = threadRow(page, workerId).getByTestId("overview-worker-now");
  await expect(doing).toHaveText("nextest running on cachyos · 22 of ~40 min");
  await expect(doing).toHaveAttribute("title", "31 of 48 passed");
  await page.screenshot({ path: testInfo.outputPath("job-row.png") });

  await openWorkerFull(page, workerId);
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

test("a queued worker names the worker ahead in its row and its thread until granted", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1680, height: 1000 });
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateAsks());
  await openOrchestrator(page, made.orchestratorThreadId);
  await page.evaluate(
    ({ id, owner }) => {
      const mock = window.gramMock!;
      mock.simulateStatus(id, "idle");
      mock.world.updateThread(owner, { title: "Build mail" });
      mock.world.updateThread(id, { lockWaits: [{ name: "build", behind: owner }] });
    },
    { id: made.working, owner: made.pushers[0] },
  );
  await expect(threadRow(page, made.working).getByTestId("overview-worker-now")).toHaveText(
    "build queued behind Build mail",
  );
  await openWorkerFull(page, made.working);
  await expect(page.getByTestId("worker-locks")).toContainText("build queued behind Build mail");
  await page.evaluate(
    (id) => window.gramMock!.world.updateThread(id, { lockWaits: [] }),
    made.working,
  );
  await expect(page.getByTestId("worker-locks")).toHaveCount(0);
});

test("a stopped worker waits under Needs you, a red build stays its worker's, and a repo without CI is a note", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.gramMockHoldGates = true;
  });
  await page.setViewportSize({ width: 1680, height: 1000 });
  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const made = await page.evaluate(() => window.gramMock!.simulateFailures());
  await openOrchestrator(page, made.orchestratorThreadId);
  const needs = group(page, "needs");
  await expect(needs.locator(`[data-thread-id="${made.stopped}"]`)).toHaveCount(1);
  await expect(needs.locator(`[data-thread-id="${made.failing}"]`)).toHaveCount(0);

  await page.goto("/t/t-flaky");
  await expect(threadRow(page, "t-flaky")).toBeVisible();
  const quiet = await page.evaluate(() => window.gramMock!.simulateNoCi());
  await openOrchestrator(page, quiet.orchestratorThreadId);
  await expect(list(page).getByTestId("board-no-ci")).toContainText(
    /^No CI on \S+: its pull requests report no hosted checks/,
  );
});

test("Show activity brings back what the clean chat leaves out, at the same place in it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1680, height: 900 });
  const made = await realistic(page);
  await openOrchestrator(page, made.orchestratorThreadId);
  const view = page.locator(`[data-thread-view="${made.orchestratorThreadId}"]`);
  const transcript = view.getByTestId("transcript");
  const work = view.locator(
    '[data-testid="tool-group"], [data-testid="tool-card"], [data-testid="turn-fold"]',
  );
  await expect(view.getByTestId("message-assistant").first()).toBeVisible();
  await expect(work).toHaveCount(0);

  // Read back a little: the message in view stays where it is when the switch changes.
  await transcript.hover();
  const scrolled = () =>
    transcript.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await page.mouse.wheel(0, -500);
  await expect.poll(scrolled).toBeGreaterThan(100);
  await steady(view.getByTestId("message-assistant"));
  const place = () =>
    transcript.evaluate((scroller) => {
      const top = scroller.getBoundingClientRect().top;
      const row = [...scroller.querySelectorAll<HTMLElement>("[data-message-id]")]
        .filter((each) => each.getBoundingClientRect().bottom > top + 40)
        .toSorted((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]!;
      return { id: row.dataset["messageId"], top: row.getBoundingClientRect().top - top };
    });
  await expect.poll(async () => (await place()).id).toBeTruthy();
  const before = await place();
  const toggle = page.getByTestId("show-activity");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(work.first()).toBeAttached();
  await expect
    .poll(() =>
      transcript.evaluate((scroller, id) => {
        const row = scroller.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
        return row === null
          ? undefined
          : row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      }, before.id),
    )
    .toBeLessThan(before.top + 60);

  // Kept across a reload, for orchestrators alone: any other thread shows its commands anyway.
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(work).toHaveCount(0);
});

test("a server that can't merge only what was reviewed offers no Ship", async ({ page }) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("gram.mock.serverLacks", "pr.mergeReviewed"),
  );
  await page.setViewportSize({ width: 1680, height: 1000 });
  const made = await realistic(page);
  await openOrchestrator(page, made.orchestratorThreadId);
  await rows(page, "review").first().click();
  await pane(page).getByTestId("work-looks-good").click();
  await threadRow(page, made.searchWorker)
    .or(pane(page).getByTestId("beside-back"))
    .first()
    .click();
  await expect(rows(page, "ship")).toHaveCount(1);
  await expect(ship(page)).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use(PHONE);

  test("the Work tab lists it, a tap opens the diff with Looks good, and Ship is a sheet", async ({
    page,
  }) => {
    const made = await realistic(page);
    await page.evaluate((id) => {
      window.history.pushState({}, "", `/t/${id}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, made.orchestratorThreadId);
    await page.getByTestId("phone-workspace-work").tap();
    await expect(rows(page, "review")).toHaveCount(2);
    await rows(page, "review").first().tap();
    const bar = page.getByTestId("phone-work-bar");
    await expect(bar).toBeVisible();
    await bar.getByTestId("work-looks-good").tap();
    await expect(rows(page, "ship")).toHaveCount(1);
    await page.getByTestId("ship").tap();
    await expect(sheet(page).getByTestId("ship-row")).toHaveCount(2);
    // Along the bottom, the window's whole width, once it has risen.
    const { width, height } = page.viewportSize()!;
    await expect
      .poll(async () => {
        const box = (await sheet(page).boundingBox())!;
        return [Math.round(box.width), Math.round(box.y + box.height)];
      })
      .toEqual([width, height]);
  });
});
