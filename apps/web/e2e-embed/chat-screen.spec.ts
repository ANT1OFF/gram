import { expect, test, type Page } from "@playwright/test";

type Embedded = { embed: { navigate: (to: string) => Promise<void> } };

const chatScreens = (page: Page) =>
  page.evaluate(
    () =>
      performance
        .getEntriesByType("resource")
        .filter(({ name }) => /\/thread-view-[^/]*\.js/.test(name)).length,
  );

const mountedOnPolicies = async (page: Page) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/govern/policies");
  await expect(page.getByTestId("embed-page")).toBeVisible();
  return errors;
};

test("a page without a chat fetches the chat screen once it is idle", async ({ page }) => {
  const errors = await mountedOnPolicies(page);
  await expect.poll(() => chatScreens(page)).toBe(1);
  await expect(page.getByTestId("shell-thread")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a person saving data downloads the chat screen with the first chat they open", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "connection", { value: { saveData: true } }),
  );
  const errors = await mountedOnPolicies(page);
  await page.waitForLoadState("networkidle");
  expect(await chatScreens(page)).toBe(0);
  await page.evaluate(() =>
    (window as unknown as Embedded).embed.navigate("/govern/beside/page-notes"),
  );
  await expect(
    page.getByTestId("shell-thread").getByText("What did the nightly sweep close?"),
  ).toBeVisible();
  expect(await chatScreens(page)).toBe(1);
  expect(errors).toEqual([]);
});
