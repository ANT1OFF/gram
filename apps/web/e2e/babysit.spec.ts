import { expect, test } from "@playwright/test";

test("turns babysit on from the PR panel and the first review notice arrives", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/t/t-flaky");
  // The PR strip's number, which opens the PR panel.
  const badge = page.getByTestId("pr-row").getByTestId("pr-row-number");
  await expect(badge).toContainText("#412");
  await badge.click();

  const panel = page.getByTestId("right-panel");
  await expect(panel.getByRole("tab", { name: "PR", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // Reviewers, labels and watching wait folded under what blocks the merge.
  await panel.getByTestId("pr-manage-toggle").click();
  const toggle = panel.getByRole("switch", { name: "Watch this PR" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(panel.getByTestId("babysit-status")).toHaveAttribute("data-phase", "watching");
  // The PR row, back once the panel is hidden, carries babysitting in a glyph of its own.
  await page.getByRole("button", { name: /^Hide right panel/ }).click();
  const marks = page.getByTestId("pr-row").getByTestId("pr-row-marks");
  await expect(marks.getByTestId("babysit-glyph")).toHaveAttribute("data-phase", "watching");
  await expect(marks.getByRole("img", { name: /^Watching PR/ })).toBeVisible();

  const notice = page.getByRole("article", { name: "Review update on #412" });
  await expect(notice).toBeVisible();
  // What the notice says is review-notice-card.test.tsx's; the round it counts is said here.
  await badge.click();
  await expect(panel.getByTestId("babysit-status")).toContainText("round 1");
});
