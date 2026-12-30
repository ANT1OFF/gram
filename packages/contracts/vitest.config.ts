import { defineProject } from "vitest/config";

import { nodeUnits } from "../../tools/check/node-units.mjs";

export default defineProject({
  test: {
    name: "contracts",
    environment: "node",
    projects: nodeUnits(import.meta.dirname),
  },
});
