import { defineProject } from "vitest/config";

import { nodeUnits } from "../../tools/check/node-units.mjs";

export default defineProject({
  test: {
    name: "desktop",
    environment: "node",
    projects: nodeUnits(import.meta.dirname, {
      include: ["src/**/*.test.ts", "build/**/*.test.mjs"],
    }),
  },
});
