import { defineProject } from "vitest/config";

import { nodeUnits } from "../../tools/check/node-units.mjs";

export default defineProject({
  test: {
    name: "server",
    environment: "node",
    projects: nodeUnits(import.meta.dirname, { fixtures: true }),
    // Real-git suites spawn dozens of git processes, which are slow on Windows runners.
    testTimeout: 30_000,
    // Cleanup hooks retry a busy temp tree for up to 20 s (`removeDir`) before leaving it behind.
    hookTimeout: 30_000,
  },
});
