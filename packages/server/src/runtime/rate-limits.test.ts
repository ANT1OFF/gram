import { describe, expect, it } from "vitest";

import { makeRateLimitGate } from "./rate-limits.ts";

describe("rate-limit notices", () => {
  it("keeps each named quota in a window apart, so a spent one hides no other", () => {
    const gate = makeRateLimitGate();
    const now = 1_790_000_000_000;
    const monthly = { status: "rejected", window: "monthly" } as const;
    expect(gate("copilot/", { ...monthly, quota: "premium_interactions" }, now)).toBe(true);
    expect(gate("copilot/", { ...monthly, quota: "chat" }, now + 1)).toBe(true);
    expect(gate("copilot/", { ...monthly, quota: "chat" }, now + 2)).toBe(false);
  });
});
