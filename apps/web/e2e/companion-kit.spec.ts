import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

// The kit in Gram: each shipped preset that is a kit avatar draws through the kit in every pose,
// and the lighter maker's parts change the stage. The full maker is the studio's (e2e-studio).

interface Preset {
  readonly id: string;
  readonly renderer: { readonly kind: string };
}

const kitPresets = (): readonly string[] =>
  (
    JSON.parse(
      readFileSync(
        new URL("../src/companion/presets/companion-presets.json", import.meta.url),
        "utf8",
      ),
    ) as { presets: Preset[] }
  ).presets
    .filter((preset) => preset.renderer.kind === "kit")
    .map((preset) => preset.id);

test("each kit preset draws through the kit, from the picker to the icon", async ({ page }) => {
  const ids = kitPresets();
  expect(ids.length).toBeGreaterThan(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  const avatar = page.getByTestId("companion-avatar");
  for (const id of ids) {
    await avatar.click({ button: "right" });
    await page.getByTestId("companion-customize").getByTestId(`companion-skin-${id}`).click();
    const figure = avatar.getByTestId("companion-figure");
    await expect(figure).toHaveAttribute("data-skin", id);
    await expect(figure).toHaveAttribute("data-drawn", "kit");
    await page.keyboard.press("Escape");
  }
});

test("the lighter maker swaps parts and colours with a live stage, and warns on low contrast", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.getByRole("button", { name: /^More/ }).first().click();
  await page.getByTestId("menu-view").click();
  await page.getByTestId("companion-enter").click();
  const setup = page.getByTestId("companion-setup");
  await setup.getByTestId("companion-make").click();
  const maker = setup.getByTestId("companion-maker");
  await maker.getByTestId("companion-maker-part-body-hexagon").click();
  await maker.getByTestId("companion-maker-part-eyes-glint").click();
  await maker.getByTestId("companion-maker-part-mouth-cat").click();
  await expect(maker.getByTestId("companion-maker-part-body-hexagon")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const stage = maker.getByTestId("companion-maker-stage");
  await expect(stage.locator("[data-morph=hexagon][data-active]").first()).toBeAttached();
  await expect(maker.getByTestId("companion-maker-part-depth-deep")).toHaveCount(0);

  await maker.getByTestId("companion-maker-tab-colours").click();
  await maker.getByTestId("companion-maker-colour-body-fg").click();
  await maker.getByTestId("companion-maker-colour-ink-fg").click();
  await expect(maker.getByTestId("companion-maker-problems")).toContainText("hard to tell");
  await expect(maker.getByTestId("companion-maker-save")).toBeDisabled();
  await maker.getByTestId("companion-maker-colour-ink-surface-1").click();
  await expect(maker.getByTestId("companion-maker-problems")).toHaveCount(0);
  await maker.getByTestId("companion-maker-cancel").click();
  await expect(setup.getByTestId("companion-maker")).toHaveCount(0);
});
