import { expect, type Page } from "@playwright/test";

import { threadRow } from "../e2e/thread-row";
import type { Shot } from "./shots";

// A button whose action is under way: Report an issue's Submit, before and while a filing that
// never answers is pending.

const openReport = async (page: Page) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await threadRow(page, "t-flaky").waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("command-palette");
  await palette.getByRole("combobox").fill(">report");
  await palette.getByText("Report an issue…", { exact: true }).click();
  const dialog = page.getByTestId("report-issue-dialog");
  await dialog.getByRole("textbox", { name: "Title" }).fill("Pin threads");
  return dialog;
};

export const PENDING_BUTTON_SHOTS: readonly Shot[] = [
  {
    name: "pending-button-idle",
    title:
      "Report an issue's Submit before it is pressed: it already holds the width of its pending words",
    open: async (page) => {
      const dialog = await openReport(page);
      await expect(dialog.getByRole("button", { name: "Submit", exact: true })).toBeEnabled();
    },
    element: (page) => page.getByTestId("report-issue-dialog"),
  },
  {
    name: "pending-button-slow",
    title: "Submit while a slow filing is under way: disabled, saying Submitting…, the same width",
    open: async (page) => {
      const dialog = await openReport(page);
      await page.evaluate(() => {
        window.gramMock!.fileIssue = () => new Promise(() => {});
      });
      await dialog.getByRole("button", { name: "Submit", exact: true }).click();
      await expect(dialog.getByRole("button", { name: "Submitting…" })).toBeDisabled();
    },
    element: (page) => page.getByTestId("report-issue-dialog"),
  },
];
