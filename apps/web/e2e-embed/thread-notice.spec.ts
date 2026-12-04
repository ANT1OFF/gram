import { expect, test, type Page } from "@playwright/test";

// A notice the embedding app sets on one thread through its handle: drawn above that thread's
// conversation only, replaced and cleared by the app, its action and dismissal reported back.

type Notices = {
  embed: {
    setThreadNotice: (threadId: string, notice: object) => void;
    clearThreadNotice: (threadId: string) => void;
    navigate: (to: string) => Promise<void>;
  };
  noticeCalls: string[];
};

const mounted = async (page: Page, path: string) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(path);
  await expect(page.getByTestId("thread-view")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-embed-shell", "on");
  return errors;
};

const set = (page: Page, threadId: string, notice: { text: string; detail?: string }) =>
  page.evaluate(
    ({ id, words }) => {
      const win = window as unknown as Notices;
      win.noticeCalls ??= [];
      win.embed.setThreadNotice(id, {
        ...words,
        tone: "needs-attention",
        dismissible: true,
        action: { label: "Fix it", run: () => win.noticeCalls.push(`run ${id}`) },
        onDismiss: () => win.noticeCalls.push(`dismiss ${id}`),
      });
    },
    { id: threadId, words: notice },
  );

const calls = (page: Page) => page.evaluate(() => (window as unknown as Notices).noticeCalls ?? []);

test("the embedding app's notice shows on its thread only, and is replaced, cleared and dismissed", async ({
  page,
}) => {
  const errors = await mounted(page, "/t/page-notes");
  const notice = page.getByTestId("host-thread-notice");
  await expect(notice).toHaveCount(0);

  await set(page, "page-notes", { text: "Running on a fallback key.", detail: "Add your own." });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("status")).toHaveText("Running on a fallback key. Add your own.");
  await expect(notice).toHaveAttribute("data-tone", "needs-attention");
  // It heads the thread's column, and takes no focus.
  const bar = await notice.boundingBox();
  const view = await page.getByTestId("thread-view").boundingBox();
  expect(bar!.y).toBeCloseTo(view!.y, 0);
  expect(bar!.width).toBeCloseTo(view!.width, 0);
  expect(await notice.evaluate((el) => el.contains(document.activeElement))).toBe(false);

  await notice.getByRole("button", { name: "Fix it" }).click();
  expect(await calls(page)).toEqual(["run page-notes"]);

  await set(page, "page-notes", { text: "Still on the fallback key." });
  await expect(notice.getByRole("status")).toHaveText("Still on the fallback key.");
  await expect(notice).toHaveCount(1);

  // Another thread doesn't show it, and coming back does.
  await page.evaluate(() => (window as unknown as Notices).embed.navigate("/t/t-flaky"));
  await expect(page.locator('[data-thread-view="t-flaky"]')).toBeVisible();
  await expect(notice).toHaveCount(0);
  await page.evaluate(() => (window as unknown as Notices).embed.navigate("/t/page-notes"));
  await expect(notice).toBeVisible();

  await page.evaluate(() => (window as unknown as Notices).embed.clearThreadNotice("page-notes"));
  await expect(notice).toHaveCount(0);
  expect(await calls(page)).toEqual(["run page-notes"]);

  await set(page, "page-notes", { text: "Dismiss me." });
  await notice.getByRole("button", { name: "Dismiss" }).press("Enter");
  await expect(notice).toHaveCount(0);
  expect(await calls(page)).toEqual(["run page-notes", "dismiss page-notes"]);
  expect(errors).toEqual([]);
});

test("a notice that comes while a question waits moves no card under the pointer", async ({
  page,
}) => {
  const errors = await mounted(page, "/t/t-question");
  const card = page.getByTestId("request-card-body").first();
  await expect(card).toBeVisible();
  const before = await card.boundingBox();
  await set(page, "t-question", {
    text: "A long notice from the app. ".repeat(12),
    detail: "With a second line.",
  });
  await expect(page.getByTestId("host-thread-notice")).toBeVisible();
  const after = await card.boundingBox();
  expect(after!.y).toBeCloseTo(before!.y, 0);
  expect(errors).toEqual([]);
});
