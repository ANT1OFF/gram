import { describe, expect, it } from "vitest";

import { modeSection } from "./choice-sections";

const section = (agent: "claude" | "copilot", value: "auto" | "dontAsk" | "plan") =>
  modeSection({ agent, value, onChange: () => {} });

describe("the mode picker", () => {
  it("lists no Auto for GitHub Copilot, and shows a thread set to one as Ask", () => {
    for (const set of ["auto", "dontAsk"] as const) {
      const copilot = section("copilot", set);
      expect(copilot.options?.map((option) => option.value)).toEqual([
        "default",
        "acceptEdits",
        "plan",
        "bypassPermissions",
      ]);
      expect(copilot.value).toBe("default");
      expect(copilot.named).toBe("Ask");
    }
    expect(section("copilot", "plan").named).toBe("Plan");
  });

  it("keeps Auto for the agents that run it", () => {
    const claude = section("claude", "auto");
    expect(claude.options?.map((option) => option.value)).toContain("auto");
    expect(claude.named).toBe("Auto");
  });
});
