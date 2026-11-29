import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "tools",
    environment: "node",
    include: [
      "oxlint/*.test.mjs",
      "oxlint/anti-slop/**/*.test.ts",
      "design-tokens/*.test.mjs",
      "release-rc/*.test.mjs",
      "release-stable/*.test.mjs",
      "release-linux/*.test.mjs",
      "mock-kit/*.test.mjs",
      "check/*.test.mjs",
      "packaging/*.test.mjs",
      "packages/*.test.mjs",
      "notices/*.test.mjs",
      "sherpa-onnx/*.test.mjs",
      "agent-guards/*.test.mjs",
      "public-text/*.test.mjs",
    ],
  },
});
