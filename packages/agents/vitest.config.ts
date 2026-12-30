import { defineProject } from "vitest/config";

import { nodeUnits } from "../../tools/check/node-units.mjs";

export default defineProject({
  test: {
    name: "agents",
    environment: "node",
    projects: nodeUnits(import.meta.dirname, {
      fixtures: true,
      // Starting the CLI through the SDK leaves an exit listener on the process.
      isolate: ["src/speed-protocol.test.ts"],
    }),
    // Cleanup hooks retry a busy temp tree on Windows for about 11 s before giving up.
    hookTimeout: 30_000,
  },
});
