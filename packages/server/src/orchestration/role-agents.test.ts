import { describe, expect, it } from "@effect/vitest";
import { roleAgentsFrom } from "./role-agents.ts";

describe("roleAgentsFrom", () => {
  it("recognizes only Grok Build and Antigravity in legacy deployment settings", () => {
    expect(roleAgentsFrom("grok")).toEqual(["grok"]);
    expect(roleAgentsFrom("antigravity, grok")).toEqual(["grok", "antigravity"]);
    expect(roleAgentsFrom(" Grok , opencode")).toEqual(["grok"]);
    expect(roleAgentsFrom("opencode,claude")).toEqual([]);
    expect(roleAgentsFrom("copilot, grok")).toEqual(["grok"]);
    expect(roleAgentsFrom(undefined)).toEqual([]);
  });
});
