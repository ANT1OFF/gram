import type { Page } from "@playwright/test";

/**
 * Merges `patch` into the mock's settings before each load. The mock keeps them in sessionStorage
 * and fills a partial save in from the defaults; merging keeps what an earlier seed set.
 */
export const seedMockSettings = (page: Page, patch: Record<string, unknown>) =>
  page.addInitScript((seed) => {
    const key = "gram.mock.settings";
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    for (const [field, value] of Object.entries(seed)) {
      saved[field] = {
        ...(saved[field] as object | undefined),
        ...(value as object),
      };
    }
    sessionStorage.setItem(key, JSON.stringify(saved));
  }, patch);

/** The realistic morning (`mock-realistic.ts`) on `/`, the right panel closed; what it made. */
export const openRealisticMorning = async (page: Page) => {
  await page.addInitScript(() => sessionStorage.setItem("gram.mock.orchestration", "realistic"));
  await seedMockSettings(page, { panel: { open: false } });
  await page.setViewportSize({ width: 1728, height: 1095 });
  await page.goto("/");
  await page.getByTestId("app-shell").waitFor();
  return page.evaluate(async () => {
    const made = await window.gramMock!.startedRealistic();
    if (made === undefined) throw new Error("the mock did not start with the realistic scenario");
    return made;
  });
};
