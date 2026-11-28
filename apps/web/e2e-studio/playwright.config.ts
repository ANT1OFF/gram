import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineConfig, devices } from "@playwright/test";

// The companion studio's run: its own Vite server on its own port, saving into a copy of the
// presets file in the temp folder (`global-setup.ts`), never the one Gram ships.
const port = process.env["GRAM_STUDIO_E2E_PORT"] ?? "5192";
const file = join(tmpdir(), "gram-studio-e2e-presets.json");

export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  globalSetup: "./global-setup.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env["CI"] ? 1 : 0,
  outputDir: "../test-results-studio",
  reporter: process.env["CI"] ? [["github"]] : [["list"]],
  webServer: {
    command: "bun run studio",
    cwd: "..",
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      GRAM_STUDIO_PORT: port,
      GRAM_STUDIO_PRESETS_FILE: file,
    },
  },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
    launchOptions: process.env["GRAM_E2E_CHROMIUM"]
      ? { executablePath: process.env["GRAM_E2E_CHROMIUM"] }
      : {},
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1400, height: 1000 } },
    },
  ],
});
