import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

// The companion button is where a person picks a look from the set Gram ships, and customizes
// their own: in its setup, and from the icon's Customize popover. Settings has none of it. An
// import is a preview that lists what it checked and removed until it is applied, and a file with
// a script in it is refused whole.

interface Preset {
  readonly id: string;
  readonly name: string;
  readonly renderer: { readonly kind: string };
}

const shipped = (): readonly Preset[] =>
  (
    JSON.parse(
      readFileSync(
        new URL("../src/companion/presets/companion-presets.json", import.meta.url),
        "utf8",
      ),
    ) as { presets: Preset[] }
  ).presets;

const GLASS = { tint: "surface-3", alpha: 0.58, blur: 22, radius: 18 };

const skinFile = (id: string, svg: string) => ({
  name: `${id}.json`,
  mimeType: "application/json",
  buffer: Buffer.from(
    JSON.stringify({
      schema: "gram.companion-skin/2",
      id,
      name: id,
      avatar: { shape: "circle", size: 40 },
      renderer: { kind: "faces", faces: { idle: { svg: "idle" } } },
      motion: { intensity: "calm" },
      colours: {},
      glass: GLASS,
      assets: { idle: { kind: "svg", svg } },
    }),
  ),
});

const openSetup = async (page: Page) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.getByRole("button", { name: /^More/ }).first().click();
  await page.getByTestId("menu-view").click();
  await page.getByTestId("companion-enter").click();
  const setup = page.getByTestId("companion-setup");
  await expect(setup).toBeVisible();
  return setup;
};

const turnOn = async (page: Page) => {
  const setup = page.getByTestId("companion-setup");
  await setup.getByTestId("companion-setup-new").click();
  await setup.getByTestId("companion-setup-name").fill("Companion e2e");
  await setup.getByTestId("companion-setup-on").click();
  await expect(page.getByTestId("app-shell")).toHaveCount(0);
};

const figure = (page: Page) => page.getByTestId("companion-avatar").getByTestId("companion-figure");

test("Settings has no companion section", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/settings/appearance");
  await expect(page.getByRole("heading", { name: "Fonts" }).first()).toBeVisible();
  await expect(page.getByTestId("companion-settings")).toHaveCount(0);
  await expect(page.getByTestId("companion-make")).toHaveCount(0);
});

test("the setup offers every shipped preset, and the pick is what the companion draws", async ({
  page,
}) => {
  const presets = shipped();
  const setup = await openSetup(page);
  const group = setup.getByTestId("companion-skins");
  await expect(group.getByRole("radio")).toHaveCount(presets.length);
  for (const preset of presets)
    await expect(setup.getByTestId(`companion-skin-${preset.id}`)).toHaveAccessibleName(
      preset.name,
    );
  const first = presets[0];
  const other = presets.find((preset) => preset.id !== first?.id);
  if (first === undefined || other === undefined) throw new Error("needs two presets");
  await expect(setup.getByTestId(`companion-skin-${first.id}`)).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await setup.getByTestId(`companion-skin-${other.id}`).click();
  await expect(setup.getByTestId(`companion-skin-${other.id}`)).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await turnOn(page);
  await expect(figure(page)).toHaveAttribute("data-skin", other.id);

  await page.reload();
  await expect(figure(page)).toHaveAttribute("data-skin", other.id);
});

test("the icon's Customize popover switches the look as it is picked, and keeps it", async ({
  page,
}) => {
  const presets = shipped();
  const other = presets[presets.length - 1];
  if (other === undefined) throw new Error("needs a preset");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Alt+6");
  const avatar = page.getByTestId("companion-avatar");
  await avatar.click({ button: "right" });
  const customize = page.getByTestId("companion-customize");
  await customize.getByTestId(`companion-skin-${other.id}`).click();
  await expect(figure(page)).toHaveAttribute("data-skin", other.id);
  await expect(customize.getByTestId(`companion-skin-${other.id}`)).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.reload();
  await expect(figure(page)).toHaveAttribute("data-skin", other.id);
});

test("a skin with a script is refused whole, and nothing changes", async ({ page }) => {
  const setup = await openSetup(page);
  await setup
    .getByTestId("companion-import-file")
    .setInputFiles(
      skinFile(
        "sneaky",
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><script>alert(1)</script><circle cx="20" cy="20" r="9"/></svg>',
      ),
    );
  await expect(setup.getByTestId("companion-import-preview")).toContainText("can't be used");
  await expect(setup.getByTestId("companion-import-problems")).toContainText("script");
  await expect(setup.getByTestId("companion-import-apply")).toBeDisabled();
  await setup.getByTestId("companion-import-discard").click();
  await expect(setup.getByTestId("companion-skin-sneaky")).toHaveCount(0);
});

test("an import previews, lists what it removed, and applies only on Apply", async ({ page }) => {
  const setup = await openSetup(page);
  await setup
    .getByTestId("companion-import-file")
    .setInputFiles(
      skinFile(
        "dotty",
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" fill="#8a8a8a" data-note="x"/></svg>',
      ),
    );
  await expect(setup.getByTestId("companion-import-poses")).toHaveAttribute("data-skin", "dotty");
  await expect(setup.getByTestId("companion-import-checked")).toContainText("no script");
  await expect(setup.getByTestId("companion-import-removed")).toContainText("data-note");
  await expect(setup.getByTestId("companion-skin-dotty")).toHaveCount(0);
  await setup.getByTestId("companion-import-apply").click();
  await expect(setup.getByTestId("companion-skin-dotty")).toHaveAttribute("aria-checked", "true");
  await turnOn(page);
  await expect(figure(page)).toHaveAttribute("data-skin", "dotty");
  await expect(figure(page)).toHaveAttribute("data-drawn", "faces");

  await page.reload();
  await expect(figure(page)).toHaveAttribute("data-skin", "dotty");
});

test("a person customizes a look in the lighter maker and it is saved as their own", async ({
  page,
}) => {
  const picked = shipped()[1];
  if (picked === undefined) throw new Error("needs two presets");
  const setup = await openSetup(page);
  await setup.getByTestId(`companion-skin-${picked.id}`).click();
  await setup.getByTestId("companion-make").click();
  const maker = setup.getByTestId("companion-maker");
  await expect(maker.getByTestId("companion-maker-name")).toHaveValue(`My ${picked.name}`);
  await expect(maker.getByTestId("companion-maker-tab-motion")).toHaveCount(0);
  await expect(maker.getByTestId("companion-maker-seed")).toHaveCount(0);
  await maker.getByTestId("companion-maker-part-body-square").click();
  await maker.getByTestId("companion-maker-part-eyes-dot").click();
  await expect(
    maker.getByTestId("companion-maker-stage").getByTestId("companion-face").first(),
  ).toBeVisible();
  await maker.getByTestId("companion-maker-name").fill("Hexie");
  await maker.getByTestId("companion-maker-name").press("Enter");
  await expect(setup.getByTestId("companion-maker")).toBeVisible();
  await maker.getByTestId("companion-maker-save").click();
  await expect(setup.getByTestId("companion-skin-hexie")).toHaveAttribute("aria-checked", "true");
  await turnOn(page);
  await expect(figure(page)).toHaveAttribute("data-skin", "hexie");

  await page.reload();
  await expect(figure(page)).toHaveAttribute("data-skin", "hexie");
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByRole("button", { name: /^More/ }).first().click();
  await page.getByTestId("menu-view").click();
  await page.getByTestId("companion-enter").click();
  await page.getByTestId("companion-skin-remove-hexie").click();
  await expect(page.getByTestId("companion-skin-hexie")).toHaveCount(0);
});

test("a described look is previewed and kept", async ({ page }) => {
  const setup = await openSetup(page);
  await setup.getByTestId("companion-describe").fill("a sleepy moss ball");
  await setup.getByTestId("companion-describe-go").click();
  await expect(setup.getByTestId("companion-import-poses")).toHaveAttribute(
    "data-skin",
    "a-sleepy-moss",
  );
  await setup.getByTestId("companion-import-apply").click();
  await expect(setup.getByTestId("companion-skin-a-sleepy-moss")).toHaveAttribute(
    "aria-checked",
    "true",
  );
});
