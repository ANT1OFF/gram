import { copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Gives the run its own copy of the presets file to save into. */
export default async function globalSetup(): Promise<void> {
  await copyFile(
    fileURLToPath(new URL("../src/companion/presets/companion-presets.json", import.meta.url)),
    join(tmpdir(), "gram-studio-e2e-presets.json"),
  );
}
