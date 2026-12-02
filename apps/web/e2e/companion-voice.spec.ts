import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

// The companion's hold to talk: Chromium's fake microphone plays a WAV file into the real capture
// worklet, the mock speech process "hears" its script, and letting go of the key sends it.

/** Three seconds of a voiced, syllable-paced sound at 16 kHz, so capture has real frames to send. */
const voiceWav = (): string => {
  const rate = 16_000;
  const samples = rate * 3;
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const syllable = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
    const voice =
      Math.sin(2 * Math.PI * 140 * t) +
      0.5 * Math.sin(2 * Math.PI * 280 * t) +
      0.25 * Math.sin(2 * Math.PI * 700 * t);
    data.writeInt16LE(Math.round(voice * syllable * 6000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  const path = join(mkdtempSync(join(tmpdir(), "gram-companion-voice-")), "voice.wav");
  writeFileSync(path, Buffer.concat([header, data]));
  return path;
};

test.use({
  launchOptions: {
    ...(process.env["GRAM_E2E_CHROMIUM"]
      ? { executablePath: process.env["GRAM_E2E_CHROMIUM"] }
      : {}),
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${voiceWav()}`,
    ],
  },
  permissions: ["microphone"],
});

const SAID = "Open the pull request as a draft.";

const withVoice = (page: Page) =>
  page.addInitScript(
    ([bindings, settings]) => {
      sessionStorage.setItem(
        bindings as string,
        JSON.stringify({ "composer.dictate": "mod+shift+space" }),
      );
      sessionStorage.setItem(settings as string, JSON.stringify({ voice: { enabled: true } }));
    },
    ["gram.mock.keybindings", "gram.mock.settings"] as const,
  );

test("holding the dictation key in the companion listens, rings the icon, and sends on release", async ({
  page,
}) => {
  await withVoice(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/t/t-flaky");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await page.evaluate((said) => {
    window.gramMock!.speech.preinstall();
    window.gramMock!.speechBridge.script = said;
  }, SAID);

  await page.keyboard.press("ControlOrMeta+Alt+6");
  await page.getByTestId("companion-avatar").click();
  const input = page.getByTestId("companion-bubble").getByLabel("Message the orchestrator");
  await expect(input).toBeFocused();
  await expect(page.getByTestId("companion-mic")).toHaveCount(0);

  await page.keyboard.down("ControlOrMeta");
  await page.keyboard.down("Shift");
  await page.keyboard.down("Space");
  await expect(page.getByTestId("companion-mic")).toHaveAttribute("data-phase", "listening");
  await expect
    .poll(() => page.evaluate(() => window.gramMock!.speechBridge.framesHeard))
    .toBeGreaterThan(10);
  await expect
    .poll(
      async () =>
        `${await input.inputValue()} ${(await page.getByTestId("dictation-partial").allTextContents()).join(" ")}`,
    )
    .toContain("draft");
  await page.keyboard.up("Space");
  await page.keyboard.up("Shift");
  await page.keyboard.up("ControlOrMeta");

  await expect(page.getByTestId("companion-mic")).toHaveCount(0);
  await expect(input).toHaveValue("");

  await page.keyboard.press("ControlOrMeta+Alt+6");
  await expect(page.getByTestId("app-shell")).toBeVisible();
  await expect(page.getByText(/pull request as a draft/i).first()).toBeVisible();
});
