import { expect, test, type Page } from "@playwright/test";

import { startHarness, type Harness } from "./harness";

// A command's output from the real server: as it comes in an open row, across a reload, and found
// again once it ended. `GRAM_REAL_E2E_WEB_DIST` and `GRAM_REAL_E2E_SERVER_BUNDLE` name another
// version's build of either side, which must show the same; `GRAM_E2E_BYTES=1` prints what it took.
const LINES = 1_200;
const last = `case ${LINES} of ${LINES}`;

let h: Harness;
let page: Page;
let received = 0;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  h = await startHarness({ env: { GRAM_GIT_SWEEP_MS: "3600000" } });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("websocket", (socket) =>
    socket.on("framereceived", ({ payload }) => (received += payload.length)),
  );
  await h.open(page, "/new");
  await page.getByRole("combobox", { name: "Project path" }).fill(h.repo);
  await expect(page.getByTestId("folder-status")).toBeVisible();
  await page.getByRole("combobox", { name: "First prompt" }).fill("hello");
  await page.getByRole("button", { name: "Start chat" }).click();
  await expect(page.getByText("echo: hello")).toBeVisible();
  received = 0;
});

test.afterAll(async () => {
  await page?.close();
  await h?.stop();
});

const card = () => page.getByTestId("tool-card").last();
const caseIn = async () =>
  Number(/case (\d+) of \d+(?![\s\S]*case \d+ of)/.exec((await card().textContent()) ?? "")?.[1]);

const openCard = async () => {
  const toggle = page.locator("[data-tool-call-ids] > button[aria-expanded='false']").last();
  await expect(card().or(toggle).first()).toBeVisible();
  if (!(await card().isVisible())) await toggle.click();
  const trigger = card().locator("button").first();
  if ((await trigger.getAttribute("data-panel-open")) === null) await trigger.click();
};

const startCommand = async () => {
  const composer = page.getByRole("combobox", { name: "Message" });
  await composer.click();
  await page.keyboard.type(`/command{${LINES}}`);
  await page.keyboard.press("Enter");
};
const took = (what: string) => {
  if (process.env["GRAM_E2E_BYTES"] === "1")
    console.log(`${what}: ${(received / 1e6).toFixed(2)} MB of JSON received`);
  received = 0;
};

test("a running command's output follows in its open row, a reload included", async () => {
  test.setTimeout(90_000);
  await startCommand();
  await openCard();
  await expect.poll(caseIn).toBeGreaterThan(50);
  const before = await caseIn();
  await expect.poll(caseIn).toBeGreaterThan(before);

  await page.reload();
  await openCard();
  await expect.poll(caseIn).toBeGreaterThan(before);
  const after = await caseIn();
  await expect.poll(caseIn).toBeGreaterThan(after);

  // What it returned is all of it, where the running row had its end.
  await expect(card()).toContainText(last, { timeout: 30_000 });
  await expect(card()).toContainText(`case 1 of ${LINES} `, { timeout: 15_000 });
  took("Open row, reloaded once");
});

test("find reaches what a closed row's output says", async () => {
  await page.reload();
  await expect(page.getByTestId("message-assistant").first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+f");
  await page.getByLabel("Find in thread").fill("case 7 of");
  await expect(page.getByTestId("find-status")).toHaveText("1 of 1");
  await expect(page.getByTestId("find-in-tool")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => [...(CSS.highlights.get("gram-find-current") ?? [])].join("")))
    .toBe("case 7 of");
  await expect(card()).toContainText(last);
  await page.keyboard.press("Escape");
  took("Reload and find");
});

test("a command whose row stays closed has its output once opened", async () => {
  test.setTimeout(90_000);
  await startCommand();
  await expect(page.getByTestId("tool-card")).toHaveCount(2);
  await expect(card().locator("button").first()).toContainText("Done", { timeout: 60_000 });
  took("Closed row");
  await openCard();
  await expect(card()).toContainText(last);
});
