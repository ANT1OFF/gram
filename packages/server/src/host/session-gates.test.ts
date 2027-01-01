import { ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { HOST_FEATURES } from "./host-features.ts";
import {
  HOST_ANTIGRAVITY_GATE_MISSING,
  HOST_OPENCODE_GATE_MISSING,
  HOST_OPENCODE_HISTORY_MISSING,
  openRefusal,
} from "./session-gates.ts";

const hello = (features: ReadonlyArray<string>) => ({ capabilities: [], features });
const OLDER = hello(HOST_FEATURES.filter((feature) => feature !== "agent-opencode-gate"));
const open = {
  handle: "h",
  agent: "opencode" as const,
  threadId: ThreadId.make("t"),
  cwd: "/work",
};

describe("an OpenCode session on a host that can't make it ask", () => {
  it.each([
    { outwardGate: "all" as const },
    { outwardGate: "irreversible" as const },
    { outwardGate: true },
    { gateConnectors: true },
    { outwardLog: "/log" },
    { readOnly: true },
    { mcpAllowlist: [] },
    { mcpDenylist: ["docs"] },
  ])("is refused when it must be held: %j", (held) => {
    expect(openRefusal(OLDER, { ...open, ...held })).toBe(HOST_OPENCODE_GATE_MISSING);
    expect(openRefusal(hello(HOST_FEATURES), { ...open, ...held })).toBeUndefined();
    expect(openRefusal(OLDER, { ...open, agent: "claude", ...held })).toBeUndefined();
  });

  it.each([{ fork: true }, { resumeAt: "m1" }])(
    "is refused when it goes back in the conversation: %j",
    (history) => {
      expect(openRefusal(OLDER, { ...open, ...history })).toBe(HOST_OPENCODE_HISTORY_MISSING);
      expect(openRefusal(hello(HOST_FEATURES), { ...open, ...history })).toBeUndefined();
    },
  );

  it("opens when nothing has to hold it", () => {
    expect(openRefusal(OLDER, open)).toBeUndefined();
    expect(openRefusal(OLDER, { ...open, outwardGate: false, mcpDenylist: [] })).toBeUndefined();
  });
});

describe("an Antigravity session on a host that can't make it ask", () => {
  const older = hello(HOST_FEATURES.filter((feature) => feature !== "agent-antigravity-gate"));
  const antigravity = { ...open, agent: "antigravity" as const };

  it.each([{ outwardGate: "all" as const }, { outwardGate: true }, { outwardLog: "/log" }])(
    "is refused when it must be held: %j",
    (held) => {
      expect(openRefusal(older, { ...antigravity, ...held })).toBe(HOST_ANTIGRAVITY_GATE_MISSING);
      expect(openRefusal(hello(HOST_FEATURES), { ...antigravity, ...held })).toBeUndefined();
    },
  );

  it("opens when nothing has to hold it", () => {
    expect(openRefusal(older, antigravity)).toBeUndefined();
  });
});
