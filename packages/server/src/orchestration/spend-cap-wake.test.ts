import { describe, expect, it } from "vitest";
import { wakeWorthy } from "./rules.ts";

// A worker a spend cap stopped is told to its orchestrator as paused at the cap, waiting on a
// person, never as an error kind and an HTTP status that read like a refused sign-in.

const capped = {
  kind: "costGuard",
  httpStatus: 402,
  text: "Spend cap reached: $25.02 of $25.00.",
} as const;

describe("a worker stopped by a spend cap, to its orchestrator", () => {
  it("wakes it as paused at the cap, not in error", () => {
    const said = wakeWorthy({ type: "workerError", worker: "Runner", error: capped });
    expect(said).toContain("paused at its spend cap");
    expect(said).toContain("$25.02 of $25.00");
    expect(said).not.toMatch(/in error|HTTP 402|costGuard/);
  });
});
