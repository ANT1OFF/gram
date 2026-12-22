import { expect, test, type Page } from "@playwright/test";

import { openOverviewDensity } from "./overview-density";
import { seedTheme } from "./seed-theme";
import { openOrchestrator, threadRow } from "./thread-row";
import { shot } from "./shots";

async function resizePane(page: Page, width: number) {
  const handle = page.getByRole("separator", { name: "Resize overview" });
  const box = (await handle.boundingBox())!;
  const current = Number(await handle.getAttribute("aria-valuenow"));
  const y = Math.max(0, box.y) + 80;
  expect(
    await page.evaluate(
      ({ x, atY }) => document.elementFromPoint(x, atY)?.getAttribute("aria-label"),
      { x: box.x + box.width / 2, atY: y },
    ),
  ).toBe("Resize overview");
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + width - current, y, { steps: 8 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute("aria-valuenow", String(width));
}

/** The density's row height in px (`--space-row`), which every overview row takes. */
const rowStep = (page: Page) =>
  page.getByTestId("overview-sidebar").evaluate((element) => {
    const probe = document.createElement("div");
    probe.style.height = "var(--space-row)";
    element.append(probe);
    const height = probe.offsetHeight;
    probe.remove();
    return height;
  });

// One mode: the palette changes nothing measured here.
for (const mode of ["dark"] as const) {
  test(`workspace names, solo threads and keyboard details survive overview resizing in ${mode}`, async ({
    page,
  }) => {
    await seedTheme(page, { palette: "minimal-ocean", mode, motion: "off" });
    await page.clock.setFixedTime(new Date("2026-06-15T08:00:00Z"));
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const made = await openOverviewDensity(page, 180);
    await openOrchestrator(page, made.orchestratorThreadId);
    const sidebar = page.getByTestId("overview-sidebar");
    const line = sidebar.locator('[data-testid="overview-workspace"][data-current]');
    const solo = threadRow(page, "t-flaky");
    await expect(line).toBeVisible();
    await solo.evaluate((element) => {
      element.dataset.resizeWitness = "same-row";
    });
    const samples: unknown[] = [];
    for (const width of [180, 280, 380, 280, 180]) {
      await resizePane(page, width);
      const rowHeight = await rowStep(page);
      const geometry = await sidebar.evaluate((element) => {
        const right = element.getBoundingClientRect().right;
        return [
          ...element.querySelectorAll<HTMLElement>(
            '[data-testid="overview-workspace-row"], [data-testid="overview-solo"]',
          ),
        ]
          .filter((row) => row.offsetHeight > 0)
          .map((row) => ({
            id: row.dataset.testid,
            height: row.offsetHeight,
            overflow: row.getBoundingClientRect().right - right,
          }));
      });
      expect(geometry.length).toBeGreaterThan(1);
      expect(geometry.every((row) => row.overflow <= 1 && row.height >= rowHeight)).toBe(true);
      await expect(solo).toHaveAttribute("data-resize-witness", "same-row");
      samples.push({ width, geometry });
      await shot(sidebar, { path: test.info().outputPath(`${mode}-${width}.png`) });
    }

    // Crossing widths keeps the focused row, and its keys go on working.
    await solo.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await expect(solo).toBeFocused();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: "More…", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
    await test.info().attach("pane-geometry", {
      body: JSON.stringify(samples, null, 2),
      contentType: "application/json",
    });
  });
}
