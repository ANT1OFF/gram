import { expect, test } from "@playwright/test";
import { shot } from "./shots";

test("automatic memory updates start on for a new workspace, wait for both time and new items, and save across route remounts", async ({
  page,
}) => {
  await page.goto("/settings/workspaces");
  const open = async () => {
    await page
      .getByRole("listitem", { name: "Workspace Automatic Dream fixture" })
      .getByTestId("workspace-link")
      .click();
    await page.getByTestId("workspace-advanced").click();
  };
  await page.waitForFunction(() => window.gramMock !== undefined);
  await page.evaluate(async () => {
    const api = window.gramMock!;
    const project = (await api.listProjects())[0]!;
    await api.saveWorkspace({
      name: "Automatic Dream fixture",
      projectIds: [project.id],
      homeProjectId: project.id,
    });
    // A charter save that takes a moment, as a real server's does: the switch shows a choice at
    // once rather than when the save and the refetch finish.
    const save = api.setOrchestratorCharter.bind(api);
    api.setOrchestratorCharter = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return save(...args);
    };
  });
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "General", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Workspaces & merging", exact: true })
    .click();
  await open();
  // Dream sits under More options on the workspace's own settings page.
  const section = page.getByTestId("workspace-page");
  const toggle = section.getByRole("switch", { name: "Update memory automatically" });
  // A new workspace starts with them on, at the defaults (`NEW_WORKSPACE_CHOICES`).
  await expect(toggle).toBeChecked();
  const threshold = section.getByRole("spinbutton", { name: "New items per update" });
  const hours = section.getByRole("spinbutton", { name: "Hours between updates" });
  await expect(threshold).toHaveValue("50");
  await expect(hours).toHaveValue("24");
  await expect(section.getByTestId("automatic-dream-progress")).toContainText(
    "after 24 h and 50 new items",
  );
  await threshold.fill("1001");
  await threshold.press("Enter");
  await expect(section.getByRole("alert")).toContainText("1 to 1000");
  await threshold.fill("25");
  await threshold.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await window.gramMock!.listWorkspaces())[0]!.charter.automaticDreamThreshold,
      ),
    )
    .toBe(25);
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "General", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Workspaces & merging", exact: true })
    .click();
  await open();
  await expect(threshold).toHaveValue("25");
  await expect(section.getByTestId("automatic-dream-progress")).toContainText("0 of 25 so far");
  await shot(section.getByTestId("automatic-dream-setting"), {
    path: test.info().outputPath("automatic-dream-settings.png"),
  });
  await toggle.uncheck();
  await expect(threshold).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "General", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Workspaces & merging", exact: true })
    .click();
  await open();
  await expect(toggle).not.toBeChecked();
});
