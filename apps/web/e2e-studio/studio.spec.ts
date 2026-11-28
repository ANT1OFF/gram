import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

// The companion studio: the set Gram ships, edited with the full maker, saved into the presets
// file after the same checks Gram reads it with, and kept in the browser until it is.

const FILE = join(tmpdir(), "gram-studio-e2e-presets.json");

interface PresetsFile {
  readonly schema: string;
  readonly presets: readonly { readonly id: string; readonly name: string }[];
}

const saved = async (): Promise<PresetsFile> =>
  JSON.parse(await readFile(FILE, "utf8")) as PresetsFile;

test("it opens on the set Gram ships, with the full maker for the first", async ({ page }) => {
  const file = await saved();
  await page.goto("/");
  await expect(page.getByTestId("studio-list").getByRole("listitem")).toHaveCount(
    file.presets.length,
  );
  await expect(page.getByTestId("studio-count")).toContainText(String(file.presets.length));
  await expect(page.getByTestId("studio-dirty")).toHaveAttribute("data-dirty", "false");
  await expect(page.getByTestId("studio-save")).toBeDisabled();
  const maker = page.getByTestId("companion-maker");
  await expect(maker.getByTestId("companion-maker-tab-motion")).toBeVisible();
  await expect(maker.getByTestId("companion-maker-seed")).toBeVisible();
});

test("an edit applies to the set, is kept across a reload, and saves into the presets file", async ({
  page,
}) => {
  const before = await saved();
  const [first, second] = before.presets;
  if (first === undefined || second === undefined) throw new Error("needs two presets");
  await page.goto("/");
  await page.getByTestId(`studio-preset-${second.id}`).click();
  const maker = page.getByTestId("companion-maker");
  await maker.getByTestId("companion-maker-name").fill("Renamed in studio");
  await maker.getByTestId("companion-maker-part-body-hexagon").click();
  await maker.getByTestId("companion-maker-save").click();
  await expect(page.getByTestId(`studio-preset-${second.id}`)).toContainText("Renamed in studio");
  await expect(page.getByTestId("studio-dirty")).toHaveAttribute("data-dirty", "true");

  await page.reload();
  await expect(page.getByTestId(`studio-preset-${second.id}`)).toContainText("Renamed in studio");
  await expect(page.getByTestId("studio-dirty")).toHaveAttribute("data-dirty", "true");
  expect((await saved()).presets[1]?.name).toBe(second.name);

  await page.getByTestId("studio-save").click();
  await expect(page.getByTestId("studio-status")).toContainText("Saved");
  await expect(page.getByTestId("studio-dirty")).toHaveAttribute("data-dirty", "false");
  const after = await saved();
  expect(after.schema).toBe("gram.companion-presets/1");
  expect(after.presets.map((p) => p.id)).toEqual(before.presets.map((p) => p.id));
  expect(after.presets[1]?.name).toBe("Renamed in studio");

  await page.reload();
  await expect(page.getByTestId("studio-dirty")).toHaveAttribute("data-dirty", "false");
  await expect(page.getByTestId("studio-revert")).toBeDisabled();
});

test("companions are added, copied, moved and deleted, and saved in that order", async ({
  page,
}) => {
  await page.goto("/");
  const items = page.getByTestId("studio-list").getByRole("listitem");
  const count = await items.count();
  await page.getByTestId("studio-new").click();
  await expect(items).toHaveCount(count + 1);
  await expect(page.getByTestId("companion-maker-name")).toHaveValue("New companion");
  await page.getByTestId("studio-duplicate").click();
  await expect(items).toHaveCount(count + 2);
  await expect(page.getByTestId("companion-maker-name")).toHaveValue("New companion copy");
  await page.getByTestId("studio-up").click();
  await expect(items.nth(count)).toContainText("New companion copy");
  await page.getByTestId("studio-save").click();
  await expect(page.getByTestId("studio-status")).toContainText(`Saved ${count + 2}`);
  const file = await saved();
  expect(file.presets.map((p) => p.id).slice(count)).toEqual([
    "new-companion-copy",
    "new-companion",
  ]);

  await page.getByTestId("studio-delete").click();
  await page.getByTestId("studio-preset-new-companion").click();
  await page.getByTestId("studio-delete").click();
  await expect(items).toHaveCount(count);
  await page.getByTestId("studio-save").click();
  await expect(page.getByTestId("studio-status")).toContainText(`Saved ${count}`);
  expect((await saved()).presets).toHaveLength(count);
});

test("a save that isn't the studio's, or isn't a valid set, writes nothing", async ({ page }) => {
  await page.goto("/");
  const before = await readFile(FILE, "utf8");
  const forged = await page.request.post("/__studio/presets", {
    data: before,
    headers: { "content-type": "application/json" },
  });
  expect(forged.status()).toBe(403);
  const bad = await page.request.post("/__studio/presets", {
    data: JSON.stringify({ schema: "gram.companion-presets/1", presets: [] }),
    headers: { "content-type": "application/json", "x-studio": "1" },
  });
  expect(bad.status()).toBe(422);
  expect(await readFile(FILE, "utf8")).toBe(before);
});

test("the set exports as the presets file and imports back", async ({ page }) => {
  await page.goto("/");
  const download = page.waitForEvent("download");
  await page.getByTestId("studio-export").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("companion-presets.json");
  const path = await file.path();
  const exported = await readFile(path, "utf8");
  expect(exported).toBe(await readFile(FILE, "utf8"));

  const current = JSON.parse(exported) as PresetsFile;
  const trimmed = { ...current, presets: current.presets.slice(0, 2) };
  await page.getByTestId("studio-import-file").setInputFiles({
    name: "companion-presets.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(trimmed)),
  });
  await expect(page.getByTestId("studio-list").getByRole("listitem")).toHaveCount(2);
  await expect(page.getByTestId("studio-dirty")).toHaveAttribute("data-dirty", "true");
  await page.getByTestId("studio-revert").click();
  await expect(page.getByTestId("studio-list").getByRole("listitem")).toHaveCount(
    current.presets.length,
  );
});
