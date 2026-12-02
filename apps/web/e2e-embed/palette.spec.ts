import { expect, test, type Page } from "@playwright/test";

// The embedding app's pages and commands in the palette (`shell.palette`): the fixture lists one
// of its agents as a page, and adds a command through `update`.

const mounted = async (page: Page, path = "/") => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(path);
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-embed-shell", "on");
  return errors;
};

test("the app's own pages and commands are found in the palette, and change with update", async ({
  page,
}) => {
  const errors = await mounted(page);
  await page.getByTestId("overview-search").click();
  const field = page.getByRole("combobox");
  // Nothing typed: the app's pages wait for a search.
  await expect(page.getByRole("group", { name: "Agents" })).toHaveCount(0);
  await field.fill("a-7");
  await page
    .getByRole("group", { name: "Agents" })
    .getByRole("option", { name: /Agent a-7/ })
    .click();
  await expect(page.getByTestId("fixture-agent")).toHaveText("Agent a-7");

  await page.evaluate(() =>
    (window as unknown as { embed: { update(next: object): void } }).embed.update({
      palette: {
        actions: [{ id: "open-a-9", label: "Open agent a-9", to: "/govern/agents/a-9" }],
      },
    }),
  );
  await page.getByTestId("overview-search").click();
  await page.getByRole("combobox").fill(">");
  const first = page.getByRole("group", { name: "Commands" }).getByRole("option").first();
  await expect(first).toContainText("Open agent a-9");
  await first.click();
  await expect(page.getByTestId("fixture-agent")).toHaveText("Agent a-9");
  expect(errors).toEqual([]);
});
