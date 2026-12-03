import { expect } from "@playwright/test";

import { openPanelTab } from "../e2e/panel-tab";
import type { Shot } from "./shots";

// Files and changed files handed to the composer as mentions: dragged in, or from a row's action.

export const PATH_MENTION_SHOTS: readonly Shot[] = [
  {
    name: "files-drag-mention",
    title:
      "src/retry.ts dragged from the Files tab onto the composer: it lands as @src/retry.ts at the caret (before: the drop did nothing)",
    open: async (page) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/t/t-flaky");
      const panel = page.getByTestId("right-panel");
      await openPanelTab(panel, "Files");
      const tree = panel.getByTestId("files-tree-pane").getByRole("tree", { name: "Files" });
      await tree.getByRole("treeitem", { name: "src", exact: true }).click();
      const composer = page.getByRole("combobox", { name: "Message" });
      await composer.fill("Why does this retry twice? Look at");
      await tree.getByRole("treeitem", { name: "retry.ts", exact: true }).dragTo(composer);
      await expect(composer).toHaveValue(/^Why does this retry twice\? Look at/);
      await tree.getByRole("treeitem", { name: "retry.ts", exact: true }).hover();
    },
  },
  {
    name: "diff-drag-mention",
    title:
      "A changed file's row dragged from the Diff tab onto the composer: it lands as @package.json (before: the drop did nothing)",
    open: async (page) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/t/t-deps");
      await page.getByTestId("turn-files-chip").click();
      const row = page.getByTestId("diff-panel").getByTestId("diff-file").first();
      const composer = page.getByRole("combobox", { name: "Message" });
      await composer.fill("Which of these bumps needs a changelog note? Start with");
      await row.locator("[data-diff-file-header]").dragTo(composer);
      await expect(composer).toHaveValue(/^Which of these bumps/);
      await page.mouse.move(700, 400);
    },
  },
];
