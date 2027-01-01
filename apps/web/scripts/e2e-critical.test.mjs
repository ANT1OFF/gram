import { expect, it, vi } from "vitest";
import CriticalEvidence from "./e2e-critical.mjs";

const verify = (tests) => {
  const reporter = new CriticalEvidence();
  reporter.onBegin({}, { allTests: () => tests });
  return reporter.onEnd({ status: "passed" });
};

it("requires passing evidence for every critical browser file, with no skips or retries", () => {
  const files = {
    "ai-helpers": 2,
    "approval-states": 4,
    "folder-access": 2,
    gateways: 4,
    "subscription-agents": 3,
  };
  const tests = Object.entries(files).flatMap(([file, length]) =>
    Array.from({ length }, () => ({
      location: { file: "/e2e/" + file + ".spec.ts" },
      expectedStatus: "passed",
      results: [{ status: "passed" }],
    })),
  );
  expect(verify(tests)).toBeUndefined();
  vi.stubEnv("GRAM_EDITED_SPECS", "board|transcript");
  try {
    const board = { location: { file: "/e2e/board.spec.ts" } };
    const transcript = { location: { file: "/e2e/transcript.spec.ts" } };
    expect(verify([...tests, board])).toEqual({ status: "failed" });
    expect(verify([...tests, board, transcript])).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
  expect(verify([])).toEqual({ status: "failed" });
  for (const [index] of tests.entries())
    expect(verify(tests.toSpliced(index, 1))).toEqual({ status: "failed" });
  for (const results of [[], [{ status: "skipped" }], [{ status: "failed" }, { status: "passed" }]])
    expect(verify([...tests, { ...tests[0], results }])).toEqual({ status: "failed" });
});
