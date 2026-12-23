import { expect, test } from "@playwright/test";
import { openPanelTab } from "./panel-tab";

test("publishes a branch, opens its PR and shows the badge", async ({ page }) => {
  await page.goto("/t/t-dark");
  const panel = page.getByTestId("right-panel");
  await openPanelTab(panel, "PR");
  await expect(panel.getByText("No PR for this branch")).toBeVisible();

  await panel.getByTestId("push-button").click();
  await expect(panel.getByTestId("push-button")).toBeHidden();

  await panel.getByTestId("create-pr-button").click();
  const dialog = page.getByTestId("create-pr-dialog");
  await expect(dialog.getByRole("textbox", { name: "Title" })).toHaveValue("Add dark mode toggle");
  await expect(dialog.getByRole("textbox", { name: "Description" })).toHaveValue(
    /- Add dark palette tokens/,
  );
  await dialog.getByRole("checkbox", { name: "Draft" }).check();
  await dialog.getByRole("button", { name: "Create PR" }).click();
  await expect(dialog).toBeHidden();

  // The panel tells the new PR, and with it hidden the PR strip does.
  await expect(panel.getByTestId("pr-panel")).toContainText("#418");
  await expect(panel.getByText("No PR for this branch")).toBeHidden();
  await page.getByRole("button", { name: /^Hide right panel/ }).click();
  const badge = page.getByTestId("pr-row").getByTestId("pr-row-number");
  await expect(badge).toContainText("#418");
});
