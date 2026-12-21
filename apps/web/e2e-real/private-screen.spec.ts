import { expect, test, type Page } from "@playwright/test";

import { startHarness, type Harness } from "./harness";

// The agent's private screen, for real: a nested compositor on an output no monitor shows, an app
// started and typed into there, and the companion's side panel streaming it. It needs a running
// Hyprland session with wayvnc, grim and foot, so it runs on a developer's Linux desktop only.
test.describe.configure({ mode: "serial" });

const SESSION = ["HYPRLAND_INSTANCE_SIGNATURE", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"] as const;
const session = Object.fromEntries(
  SESSION.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  }),
);

test.skip(
  Object.keys(session).length < SESSION.length,
  "The private screen needs a Hyprland session; run this spec from one.",
);

let h: Harness;
let page: Page;

test.beforeAll(async ({ browser }) => {
  h = await startHarness({ env: session });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ...(process.env["GRAM_E2E_SHOTS"] === "1"
      ? { recordVideo: { dir: test.info().outputDir, size: { width: 1280, height: 800 } } }
      : {}),
  });
  page = await context.newPage();
});

test.afterAll(async () => {
  await page?.context().close();
  await h?.stop();
});

const say = async (text: string) => {
  const box = page.getByLabel("Message the orchestrator");
  await box.fill(text);
  await box.press("Enter");
};

const allow = async () => {
  await page.getByTestId("companion-ask").first().click();
  const decide = page.getByTestId("companion-decide");
  await decide
    .getByRole("button", { name: /^Allow/ })
    .first()
    .click();
  await expect(decide).toHaveCount(0);
};

test("an agent starts an app on its own screen and types there, and the companion streams it", async () => {
  const testInfo = test.info();
  await h.open(page, "/new");
  await page.getByRole("combobox", { name: "Project path" }).fill(h.repo);
  await expect(page.getByTestId("where-folder")).toHaveText("web");
  await page.getByRole("combobox", { name: "First prompt" }).fill("Hello");
  await page.getByRole("button", { name: "Start chat" }).click();
  await expect(page.getByText("echo: Hello")).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  await expect(page.getByLabel("Message the orchestrator")).toBeVisible();
  await expect(page.getByTestId("companion-side")).toHaveCount(0);

  await say(`/call computer ${JSON.stringify({ action: "open", command: "foot" })}`);
  await allow();
  await allow();

  const side = page.getByTestId("companion-side");
  const watch = page.getByTestId("companion-side-chip");
  await expect(watch).toHaveAccessibleName("Watch screen · live", { timeout: 60_000 });
  await expect(side).toHaveCount(0);
  await watch.click();
  await expect(side).toHaveAttribute("data-tab", "screen", { timeout: 60_000 });
  const frame = side.getByTestId("companion-side-frame");
  await expect(frame).toHaveAttribute("src", /^data:image\/jpeg;base64,/, { timeout: 30_000 });
  await expect(side.getByTestId("companion-side-status")).toContainText("Started an app");
  await expect(page.getByText(/echo: computer → /).first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: testInfo.outputPath("started.png") });

  const before = await frame.getAttribute("src");
  await say(
    `/call computer ${JSON.stringify({ action: "type", text: "echo typed by the agent\n" })}`,
  );
  await expect(side.getByTestId("companion-side-status")).toContainText("Typed 24 characters", {
    timeout: 30_000,
  });
  await expect.poll(() => frame.getAttribute("src"), { timeout: 15_000 }).not.toBe(before);
  await page.screenshot({ path: testInfo.outputPath("typed.png") });

  await side.getByRole("button", { name: "Minimise" }).click();
  await expect(page.getByTestId("companion-side-chip")).toHaveAccessibleName("Watch screen · live");
  await page.getByTestId("companion-side-chip").click();
  await expect(side).toBeVisible();

  // Outside the companion the main window still says a screen is live, and turning the setting
  // off ends it.
  await page.keyboard.press("ControlOrMeta+Alt+6");
  await expect(page.getByTestId("private-screen-chip")).toBeVisible();
  await page.goto(`${h.origin_url()}/settings/agents`);
  await expect(page.getByTestId("private-screen-chip")).toBeVisible();
  await page.getByTestId("private-screen-settings").getByRole("switch").click();
  await expect(page.getByTestId("private-screen-chip")).toHaveCount(0, { timeout: 30_000 });
});
