import { defineProject } from "vitest/config";

import { nodeUnits } from "../../tools/check/node-units.mjs";

export default defineProject({
  test: {
    name: "shell",
    environment: "node",
    projects: nodeUnits(import.meta.dirname, { fixtures: true }),
  },
});
