import { expect, test, type Page } from "@playwright/test";

// An embedding app's companion avatars. Companion mode isn't offered inside an embedding app, so
// what shows is what mounting did: the skins went through Gram's import checks (the one with a
// script is left out, with a warning naming why), and the app's default is the skin worn until the
// person picks one in Gram itself.

const mounted = async (page: Page, path = "/") => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(path);
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-embed-shell", "on");
  return errors;
};

const worn = (page: Page) =>
  page.evaluate(
    () =>
      (
        JSON.parse(localStorage.getItem("gram.companion") ?? "{}") as {
          state?: { skin?: string };
        }
      ).state?.skin,
  );

test("the app's companion skins pass Gram's import checks, and its default is worn", async ({
  page,
}) => {
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning") warnings.push(message.text());
  });
  const errors = await mounted(page, "/?companion-skins");
  await expect.poll(() => worn(page)).toBe("moss");
  expect(
    warnings.some((w) => w.includes("companion skin was left out") && w.includes("script")),
  ).toBe(true);
  expect(warnings.filter((w) => w.includes("companion skin was left out"))).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("without companion skins, nothing is worn until the person picks", async ({ page }) => {
  const errors = await mounted(page);
  expect(await worn(page)).not.toBe("moss");
  expect(errors).toEqual([]);
});
