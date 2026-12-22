import { expect, test, type Page } from "@playwright/test";

import { withActivity } from "./activity";

import type { MockOneThreadSimulation } from "../src/api/mock-asks";
import { pressFirstWorkspaceKey } from "./thread-row";
import { openPanelTab } from "./panel-tab";

test.beforeEach(({ page }) => withActivity(page));

// The overview sidebar's extras: Pull requests, folded until opened, the way into History, the usage
// meters and worker slots at its foot, off by default, and Settings → General's Sidebar sections.
// Each is checked against what the right panel's PR lists, ⌘J's list, the title bar's meter and the
// ledger say. History itself is history.spec.ts's. Mock state lives in memory, so every step after the seed stays
// inside the app, bar the reload the settings are kept across.

const MOCK_SETTINGS_KEY = "gram.mock.settings";

/**
 * `kept` is what the window keeps of its layout by itself, outside the settings (`gram.layout`), as
 * where each PR list shows; `layout` is the settings' own.
 */
const start = async (
  page: Page,
  kept: Record<string, unknown> = {},
  layout: Record<string, unknown> = {},
) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(
    ([key, own, settings]) => {
      if (sessionStorage.getItem(key) === null) {
        sessionStorage.setItem(key, JSON.stringify({ panel: { open: false }, layout: settings }));
        localStorage.setItem("gram.layout", JSON.stringify({ state: own, version: 1 }));
      }
    },
    [MOCK_SETTINGS_KEY, kept, layout] as const,
  );
  await page.goto("/t/t-flaky");
  await page.getByLabel("Message", { exact: true }).waitFor();
  const made: MockOneThreadSimulation = await page.evaluate(() =>
    window.gramMock!.simulateOneThread(),
  );
  await pressFirstWorkspaceKey(page);
  await expect(page).toHaveURL(new RegExp(`/t/${made.orchestratorThreadId}$`));
  await expect(page.getByTestId("feature-card").first()).toBeVisible();
  return made;
};

const overview = (page: Page) => page.getByTestId("overview-sidebar");
const section = (page: Page, id: string) => page.getByTestId(`overview-section-${id}`);
const sectionTitle = (page: Page, id: string) =>
  section(page, id).getByRole("heading").getByRole("button");
const storedLayout = (page: Page) =>
  page.evaluate(
    (key) =>
      (JSON.parse(sessionStorage.getItem(key) ?? "{}").layout ?? {}) as Record<string, unknown>,
    MOCK_SETTINGS_KEY,
  );

/** Each row's kind, `owner/repo#n` and title, as the overview lists them. */
const overviewPrs = (page: Page) =>
  section(page, "pullRequests")
    .getByTestId("overview-pr")
    .evaluateAll((rows) =>
      rows.map((row) => ({
        kind: row.getAttribute("data-kind"),
        pr: row.getAttribute("data-pr"),
        title: row.querySelector('[data-testid="overview-pr-title"]')?.textContent,
      })),
    );

/** The same of the right panel's Review requests and Open PRs, from each row's name. */
const panelPrs = async (page: Page) => {
  const read = (testId: string, kind: string) =>
    page
      .getByTestId("right-panel")
      .getByTestId(testId)
      .getByRole("button", { name: /^Open .+#\d+ on GitHub: / })
      .evaluateAll(
        (buttons, k) =>
          buttons.map((button) => {
            const [, pr, title] = /^Open (.+#\d+) on GitHub: (.*)$/.exec(
              button.getAttribute("aria-label") ?? "",
            )!;
            return { kind: k, pr, title };
          }),
        kind,
      );
  return [...(await read("review-requests", "review")), ...(await read("open-prs", "yours"))];
};

const byPr = (a: { pr: string | null | undefined }, b: { pr: string | null | undefined }) =>
  (a.pr ?? "").localeCompare(b.pr ?? "");

/** Both PR lists placed in the right panel as well, where they can be read beside the overview. */
const IN_PANEL = { reviewRequestsPlacement: "panel", openPrsPlacement: "panel" } as const;

/** Shows the right panel on its Reviews tab, where the lists placed there are. */
const toPanel = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+Alt+b");
  const panel = page.getByTestId("right-panel");
  await openPanelTab(panel, /Reviews/);
  await expect(panel.getByRole("tab", { name: /Reviews/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  return panel;
};

test("Pull requests start folded in At rest and list the PR lists' PRs, opening one on GitHub", async ({
  page,
}) => {
  await start(page, IN_PANEL);
  const title = sectionTitle(page, "rest");
  await expect(title).toHaveAttribute("aria-expanded", "false");
  const rows = section(page, "pullRequests").getByTestId("overview-pr");
  await expect(rows.first()).toBeHidden();
  // Folded or open, At rest says how many it holds in its title's count column.
  const count = Number(
    await section(page, "rest").getByTestId("overview-section-rest-count").textContent(),
  );

  await title.click();
  await expect(title).toHaveAttribute("aria-expanded", "true");
  await expect(rows.first()).toBeVisible();
  const listed = await overviewPrs(page);
  expect(listed.length).toBeGreaterThan(1);
  expect(count).toBeGreaterThanOrEqual(listed.length);
  await expect(title).toHaveAccessibleName(`At rest, ${count}`);
  await expect(section(page, "pullRequests")).toHaveAccessibleName("Pull requests");
  // The review requests first, then your own, each under its own sub-heading; `repo#n · author`,
  // which list and every mark are on its hover.
  expect(listed.map((row) => row.kind)).toEqual(
    listed.map((row) => row.kind).toSorted((a, b) => (a === b ? 0 : a === "review" ? -1 : 1)),
  );
  // Each kind under its own heading, its count in the titles' right column.
  await expect(section(page, "pullRequests").getByTestId("overview-pr-kind")).toHaveText([
    /^Review requests\d+$/,
    /^Your PRs\d+$/,
  ]);
  const first = rows.first();
  await expect(first).toHaveAttribute("title", /\nReview requests · [\w.-]+#\d+( · .+)?\n/);
  await expect(first).toHaveAccessibleName(/^Open .+#\d+ on GitHub: .+, .+#\d+( · .+)?, Review/);
  // One glyph, and one line: its title, then its short ref at the edge; its author on hover.
  await expect(first.getByTestId("overview-pr-glyph").locator("svg")).toHaveCount(1);
  await expect(first.locator("[data-pr-mark]")).toHaveCount(1);
  await expect(first.getByTestId("overview-pr-sub")).toHaveText(/^[\w.-]+#\d+$/);
  const rowHeight = (await first.boundingBox())!.height;
  expect(rowHeight).toBe(36);

  // A click opens it on GitHub, as the lists' rows do.
  const url = await page.evaluate(async (pr) => {
    const { requests } = await window.gramMock!.listReviewRequests();
    const { prs } = await window.gramMock!.listOpenPrs();
    return [...requests, ...prs].find((each) => `${each.repo}#${each.number}` === pr)?.url;
  }, listed[0]!.pr);
  expect(url).toBeDefined();
  await first.click();
  await expect.poll(() => page.evaluate(() => window.gramMock?.opened)).toContain(url);

  // The same PRs as the lists in the right panel, in the same window.
  const panel = await toPanel(page);
  await expect(panel.getByTestId("review-requests")).toBeVisible();
  await expect(panel.getByTestId("open-prs")).toBeVisible();
  const inPanel = await panelPrs(page);
  expect(inPanel.toSorted(byPr)).toEqual(listed.toSorted(byPr));
});

test("At rest stays folded until opened, kept across a reload, and leaves out a PR list placed nowhere", async ({
  page,
}) => {
  await start(page, IN_PANEL);
  const title = sectionTitle(page, "rest");
  await title.click();
  await expect(title).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(sectionTitle(page, "rest")).toHaveAttribute("aria-expanded", "true");
  const kinds = section(page, "pullRequests").getByTestId("overview-pr");
  await expect(kinds.and(page.locator('[data-kind="review"]')).first()).toBeVisible();
  await expect(kinds.and(page.locator('[data-kind="yours"]')).first()).toBeVisible();

  // Review requests placed nowhere, from the list's own menu in the right panel (a right-click on
  // its first repository's heading): gone here too.
  const panel = await toPanel(page);
  await panel
    .getByTestId("review-requests")
    .getByRole("heading")
    .first()
    .click({ button: "right" });
  const menu = page.getByTestId("review-requests-menu");
  await menu.getByRole("menuitem", { name: "Show in" }).hover();
  await page.getByRole("menuitemradio", { name: "Hidden" }).click();
  await expect(page.getByTestId("review-requests")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(overview(page)).toBeVisible();
  await expect(kinds.and(page.locator('[data-kind="review"]'))).toHaveCount(0);
  await expect(kinds.and(page.locator('[data-kind="yours"]')).first()).toBeVisible();
});

test("the foot is off by default, and the orchestrator's line keeps the slots on its hover", async ({
  page,
}) => {
  const made = await start(page);
  await expect(overview(page).getByTestId("overview-foot")).toHaveCount(0);
  const { budget } = await page.evaluate(
    (id) => window.gramMock!.orchestratorLedger(id as never),
    made.workspaceId,
  );
  const slots = `Worker slots ${budget.liveWorkers} of ${budget.maxConcurrentWorkers}`;
  const line = overview(page).getByTestId("overview-workspace-row").first();
  await expect(line).toHaveAttribute("title", new RegExp(slots));
  await expect(line).toHaveAttribute("aria-label", new RegExp(slots));
});

test("the foot, turned on, matches the title bar meter's usage, and its slots the cap and held briefs", async ({
  page,
}) => {
  const made = await start(page, {}, { overviewSections: { usage: true } });
  const foot = overview(page).getByTestId("overview-foot");
  await expect(foot).toBeVisible();

  // The title bar's popover, each provider's 5-hour row.
  await page.getByTestId("usage-meter").click();
  const popover = page.getByRole("dialog", { name: "Subscription usage" });
  const fiveHour = async (provider: string) => {
    const row = popover
      .getByRole("region", { name: provider })
      .locator('[data-testid="usage-limit-row"][data-window="fiveHour"]');
    // The popover says "42%" and "12:30" under its Used and Resets columns; the foot, "42% · 12:30".
    const used = (await row.getByTestId("usage-limit-used").textContent()) ?? "";
    const reset = (await row.getByTestId("usage-limit-reset").textContent()) ?? "";
    return { percent: used.replace(/ used$/, ""), resets: reset.replace(/^Resets /, "") };
  };
  const claude = await fiveHour("Claude Code");
  const codex = await fiveHour("Codex");
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();

  const meters = foot.getByTestId("overview-usage");
  await expect(meters).toHaveCount(2);
  await expect(meters.nth(0)).toHaveAttribute("data-provider", "claude");
  await expect(meters.nth(0).getByTestId("overview-usage-text")).toHaveText(
    `${claude.percent} · ${claude.resets}`,
  );
  await expect(meters.nth(0)).not.toHaveAttribute("data-warn");
  await expect(meters.nth(1)).toHaveAttribute("data-provider", "codex");
  await expect(meters.nth(1).getByTestId("overview-usage-text")).toHaveText(
    `${codex.percent} · ${codex.resets}`,
  );
  // Codex's 85% is short of the warning, as the title bar's meter says.
  await expect(meters.nth(1)).not.toHaveAttribute("data-warn");
  await expect(page.getByTestId("usage-meter")).not.toHaveAttribute("data-warn");

  // Slots: the workspace's live workers against its cap, and its held briefs.
  await page.evaluate(
    (id) =>
      window.gramMock!.simulateHeldBrief(id as never, {
        feature: "nightly-report",
        title: "Nightly report",
        agent: "codex",
        usedPct: 85,
        until: Date.now() + 60 * 60_000,
      }),
    made.workspaceId,
  );
  const ledger = () =>
    page.evaluate(async (id) => {
      const { budget, held } = await window.gramMock!.orchestratorLedger(id);
      return {
        live: budget.liveWorkers,
        cap: budget.maxConcurrentWorkers,
        held: held?.length ?? 0,
      };
    }, made.workspaceId);
  const slots = foot.getByTestId("overview-slots");
  await expect.poll(async () => (await ledger()).held).toBe(1);
  const want = await ledger();
  await expect(slots).toHaveAttribute("data-held", "1");
  await expect(slots).toHaveAttribute("data-live", String(want.live));
  await expect(slots).toHaveAttribute("data-cap", String(want.cap));
  await expect(slots.getByTestId("overview-slots-text")).toHaveText(
    `${want.live} of ${want.cap} · 1 held`,
  );
  await expect(slots).toContainText("Worker slots");
  await expect(slots.locator("i[data-taken]")).toHaveCount(Math.min(want.live, want.cap));
});

test("⌘J opens the Workers tab whether the overview is open or hidden, and puts the panel back", async ({
  page,
}) => {
  await start(page);
  const list = page.getByTestId("workers-panel");
  await expect(overview(page).getByTestId("overview-worker").first()).toBeVisible();

  // The overview open: the tab, not a jump into the overview's rows. The workers are listed once:
  // the current workspace hands its rows to the pane, folding them to its line, which says they
  // are in Workers, and its chevron leads there. A worker that needs you stays in sight under it.
  await page.getByLabel("Message", { exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+KeyJ");
  await expect(list).toBeVisible();
  const current = overview(page).locator('[data-testid="overview-workspace"][data-current]');
  await expect(current.getByTestId("overview-workspace-summary")).toHaveText(/^\d+ in Workers$/);
  await expect(
    current.locator('[data-testid="overview-worker"]:not([data-asking]):not([data-tone="needs"])'),
  ).toHaveCount(0);
  await expect(current.getByTestId("overview-workspace-fold")).toHaveAttribute(
    "data-in-tab",
    "true",
  );
  await page.keyboard.press("ControlOrMeta+KeyJ");
  await expect(list).toBeHidden();
  await expect(current.getByTestId("overview-workspace-summary")).not.toHaveText(/in Workers/);
  await expect(current.getByTestId("overview-worker").first()).toBeVisible();

  // Hidden, the same tab.
  await page.keyboard.press("ControlOrMeta+KeyB");
  await expect(overview(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+KeyJ");
  await expect(list).toBeVisible();
  await page.keyboard.press("ControlOrMeta+KeyJ");
  await expect(list).toBeHidden();
});

/** Settings → General's Sidebar sections, and where each of its boxes shows in the overview. */
const sidebarSections = (page: Page) => {
  const group = page.getByRole("group", { name: "Sidebar sections" });
  const box = (name: string) => group.getByRole("checkbox", { name });
  const labels = {
    solo: "Solo threads",
    pullRequests: "Pull requests",
    doneToday: "History",
    usage: "Usage and slots",
  } as const;
  const shown = {
    solo: section(page, "solo"),
    pullRequests: section(page, "pullRequests"),
    doneToday: overview(page).getByTestId("overview-history"),
    usage: overview(page).getByTestId("overview-foot"),
  } as const;
  // Settings keeps the overview's column for its Back strip, so each box's effect shows on leaving.
  const open = async () => {
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(group).toBeVisible();
  };
  const leave = async () => {
    await page.getByTestId("settings-back").click();
    await expect(overview(page)).toBeVisible();
  };
  // A reload loses the mock's threads, and an empty section stays away by itself, so they are seeded
  // again: what stays away after it does so because it is turned off.
  const reseed = async () => {
    await page.evaluate(() => window.gramMock!.simulateOneThread());
    await expect(section(page, "orchestrators")).toBeVisible();
  };
  /** What the settings store for the boxes in `off`: only what differs from the defaults. */
  const stored = (off: Partial<Record<keyof typeof labels, false>>) => {
    const { usage, ...rest } = off;
    return usage === false ? rest : { ...rest, usage: true };
  };
  return { group, box, labels, shown, open, leave, reseed, stored };
};

test("Settings' Sidebar sections hides each section, kept across a reload", async ({ page }) => {
  await start(page);
  const { group, box, labels, shown, open, leave, reseed, stored } = sidebarSections(page);
  // The pull requests are in At rest: opened, so they show (its fold is kept across reloads).
  await section(page, "rest")
    .getByRole("button", { name: /^At rest, \d+$/ })
    .click();
  await expect(shown.usage).toHaveCount(0);
  for (const key of ["solo", "pullRequests", "doneToday"] as const) {
    await expect(shown[key]).toBeVisible();
  }

  await open();
  await expect(group.getByRole("checkbox")).toHaveCount(4);
  await expect(box(labels.usage)).not.toBeChecked();

  // Usage starts off, so turning it on is what is stored; it is shown from there.
  await box(labels.usage).check();
  await expect
    .poll(async () => (await storedLayout(page))["overviewSections"])
    .toEqual({ usage: true });
  for (const label of Object.values(labels)) await expect(box(label)).toBeChecked();
  await leave();
  await expect(shown.usage).toBeVisible();
  await open();

  // One at a time: each off leaves the ones still on, and only what differs is stored.
  const off: Partial<Record<keyof typeof labels, false>> = {};
  for (const [key, label] of Object.entries(labels) as [keyof typeof labels, string][]) {
    await box(label).uncheck();
    off[key] = false;
    await expect
      .poll(async () => (await storedLayout(page))["overviewSections"] ?? {})
      .toEqual(stored(off));
    await leave();
    await expect(shown[key]).toHaveCount(0);
    for (const [other, where] of Object.entries(shown)) {
      if (!(other in off)) await expect(where).toBeVisible();
    }
    await open();
  }

  // Kept across a reload.
  await page.reload();
  await expect(group).toBeVisible();
  for (const label of Object.values(labels)) await expect(box(label)).not.toBeChecked();
  await leave();
  await reseed();
  for (const where of Object.values(shown)) await expect(where).toHaveCount(0);
});

// Where the test above leaves off, every section off and At rest open, as stored settings.
test("Settings' Sidebar sections shows each section again, kept across a reload", async ({
  page,
}) => {
  const off: Partial<Record<"solo" | "pullRequests" | "doneToday" | "usage", false>> = {
    solo: false,
    pullRequests: false,
    doneToday: false,
    usage: false,
  };
  const { group, box, labels, shown, open, leave, reseed, stored } = sidebarSections(page);
  await start(page, { overviewUnfolded: ["rest"] }, { overviewSections: stored(off) });
  for (const where of Object.values(shown)) await expect(where).toHaveCount(0);
  await open();
  for (const label of Object.values(labels)) await expect(box(label)).not.toBeChecked();

  // Back on, one by one, each showing again.
  for (const [key, label] of Object.entries(labels) as [keyof typeof labels, string][]) {
    await box(label).check();
    delete off[key];
    await expect
      .poll(async () => (await storedLayout(page))["overviewSections"] ?? {})
      .toEqual(stored(off));
    await leave();
    await expect(shown[key]).toBeVisible();
    await open();
  }
  await page.reload();
  await expect(group).toBeVisible();
  for (const label of Object.values(labels)) await expect(box(label)).toBeChecked();
  await leave();
  await reseed();
  for (const where of Object.values(shown)) await expect(where).toBeVisible();
  await open();

  // Usage off again is the default: nothing is stored.
  await box(labels.usage).uncheck();
  await expect.poll(async () => (await storedLayout(page))["overviewSections"]).toBeUndefined();
});
