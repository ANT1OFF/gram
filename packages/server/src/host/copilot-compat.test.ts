import { ThreadId, type UserInput } from "@gram/contracts";
import type { HostSessionOpen } from "@gram/contracts/host";
import { describe, expect, it } from "vitest";

import { copilotRunsOn } from "../agent-runtime/copilot-account.ts";
import { HOST_FEATURES } from "./protocol.ts";
import { HOST_COPILOT_MISSING, openRefusal, readableBy } from "./session-gates.ts";

const hello = (features: ReadonlyArray<string>) =>
  ({ capabilities: [], features }) as unknown as Parameters<typeof openRefusal>[0];

const open = (agent: HostSessionOpen["agent"]): HostSessionOpen => ({
  handle: "h-1",
  agent,
  threadId: ThreadId.make("t-1"),
  cwd: "/work",
});

const RUNS_COPILOT = [...HOST_FEATURES, "agent-copilot"];

const limit = (agent: string, window: string) => ({ agent, window, usedPct: 40 });

const digest = (agents: ReadonlyArray<string>, limits?: ReadonlyArray<ReturnType<typeof limit>>) =>
  ({
    text: "digest",
    notice: {
      kind: "orchestration",
      budget: {
        liveWorkers: 1,
        maxConcurrentWorkers: 4,
        costUsdToday: 0,
        ...(limits ? { limits } : {}),
      },
      features: [
        { feature: "f", workers: agents.map((agent) => ({ threadId: `t-${agent}`, agent })) },
      ],
    },
  }) as unknown as UserInput;

const limitsOf = (input: UserInput) =>
  (input.notice as unknown as { budget: { limits?: unknown[] } }).budget.limits;

const workersOf = (input: UserInput) =>
  (input.notice as unknown as { features: [{ workers: unknown[] }] }).features[0].workers;

describe("a joined machine, whose gram-host has no Copilot host yet", () => {
  it("doesn't name agent-copilot, so a Copilot thread there is refused in plain words", () => {
    expect(HOST_FEATURES).not.toContain("agent-copilot");
    const refused = openRefusal(hello(HOST_FEATURES), open("copilot"));
    expect(refused).toBe(HOST_COPILOT_MISSING);
    expect(refused).toMatch(/joined machines don't run it/);
    expect(openRefusal(hello(HOST_FEATURES), open("claude"))).toBeUndefined();
    expect(openRefusal(hello(RUNS_COPILOT), open("copilot"))).toBeUndefined();
  });

  it("reads a digest with a Copilot worker's agent left out, the rest kept", () => {
    const read = readableBy(hello(HOST_FEATURES))(digest(["claude", "copilot"]));
    expect(workersOf(read)).toEqual([
      { threadId: "t-claude", agent: "claude" },
      { threadId: "t-copilot" },
    ]);
    const knows = readableBy(hello(RUNS_COPILOT))(digest(["copilot"]));
    expect(workersOf(knows)).toEqual([{ threadId: "t-copilot", agent: "copilot" }]);
  });

  it("reads a digest's budget without Copilot's monthly limits, which its release can't decode", () => {
    const both = [limit("claude", "fiveHour"), limit("copilot", "monthly")];
    const read = readableBy(hello(HOST_FEATURES))(digest(["claude"], both));
    expect(limitsOf(read)).toEqual([limit("claude", "fiveHour")]);
    expect(workersOf(read)).toEqual([{ threadId: "t-claude", agent: "claude" }]);
    const knows = readableBy(hello(RUNS_COPILOT))(digest(["claude"], both));
    expect(limitsOf(knows)).toEqual(both);
  });
});

describe("Windows, where Gram doesn't run Copilot yet", () => {
  it("counts as having no Copilot runtime", () => {
    expect(copilotRunsOn("win32", "win32-x64")).toBe(false);
    expect(copilotRunsOn("darwin", "darwin-arm64")).toBe(true);
    expect(copilotRunsOn("linux", undefined)).toBe(false);
  });
});
