import { expect, test } from "@playwright/test";

// A focus turns the companion toward a connected source: its own thread is told to read only, its
// open items lead the dropdown, and turning back to the workspaces leaves them.

test("a focus set up in Customize reads its source's open items in its own thread, and turns back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  const avatar = page.getByTestId("companion-avatar");
  await expect(avatar).toBeVisible();

  await avatar.click({ button: "right" });
  const customize = page.getByTestId("companion-customize");
  await customize.getByTestId("companion-focus-add").click();
  await customize.getByTestId("companion-focus-server").fill("bad name");
  await customize.getByTestId("companion-focus-save").click();
  await expect(customize.getByText("Name the MCP server")).toBeVisible();
  await customize.getByTestId("companion-focus-server").fill("example");
  await customize.getByTestId("companion-focus-name").fill("Example source");
  await customize.getByTestId("companion-focus-save").click();
  await expect(
    customize.locator("[data-testid=companion-workspace][aria-checked=true]"),
  ).toHaveAttribute("data-workspace-id", "focus:example");
  await page.keyboard.press("Escape");

  await avatar.click();
  const bubble = page.getByTestId("companion-bubble");
  const focus = bubble.getByTestId("companion-focus");
  await expect(focus).toContainText("Example source");
  await expect(focus).toContainText("read-only");
  const items = focus.getByTestId("companion-focus-item");
  await expect(items).toHaveCount(2);
  await expect(items.first()).toHaveAttribute("data-kind", "approval");
  await expect(focus.getByRole("region", { name: "Failed" })).toContainText(
    "Nightly report agent stopped",
  );
  const focusThread = await bubble.getAttribute("data-thread-id");
  expect(focusThread).toBeTruthy();
  expect(focusThread).not.toBe("t-flaky");

  await items.first().click();
  await expect(focus.getByTestId("companion-focus-open")).toHaveText("Open in Example source");
  await focus.getByTestId("companion-focus-ask").click();
  await expect(bubble.getByLabel("Ask about your Example source work")).toBeVisible();
  await expect(bubble).toContainText(
    "Reads only. Anything that changes Example source asks you first.",
  );

  const stored = await page.evaluate(
    () =>
      (
        JSON.parse(localStorage.getItem("gram.companion") ?? "{}") as {
          state?: { focus?: string; focuses?: { threadId?: string }[] };
        }
      ).state,
  );
  expect(stored?.focus).toBe("example");
  expect(stored?.focuses?.[0]?.threadId).toBe(focusThread);

  await page.keyboard.press("Escape");
  await avatar.click({ button: "right" });
  await customize
    .locator('[data-testid=companion-workspace][data-workspace-id="focus:example"]')
    .click();
  await page.keyboard.press("Escape");
  await avatar.click();
  await expect(bubble.getByTestId("companion-focus")).toHaveCount(0);
  await expect(bubble).toHaveAttribute("data-thread-id", "t-flaky");
});
