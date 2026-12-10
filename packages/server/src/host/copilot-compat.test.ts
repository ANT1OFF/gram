import { ThreadId, type UserInput } from "@gram/contracts";
import type { HostSessionOpen } from "@gram/contracts/host";
import { describe, expect, it } from "vitest";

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

describe("a host that doesn't name agent-copilot", () => {
  it("this build's own host doesn't name it yet, so no GitHub Copilot session opens on one", () => {
    expect(HOST_FEATURES).not.toContain("agent-copilot");
    expect(openRefusal(hello(HOST_FEATURES), open("copilot"))).toBe(HOST_COPILOT_MISSING);
    expect(openRefusal(hello(HOST_FEATURES), open("claude"))).toBeUndefined();
  });

  it("a host that names it is sent the session", () => {
    expect(
      openRefusal(hello([...HOST_FEATURES, "agent-copilot"]), open("copilot")),
    ).toBeUndefined();
  });

  it("reads a digest with a Copilot worker's agent left out, the rest kept", () => {
    const read = readableBy(hello(HOST_FEATURES))(digest(["claude", "copilot"]));
    expect(workersOf(read)).toEqual([
      { threadId: "t-claude", agent: "claude" },
      { threadId: "t-copilot" },
    ]);
    const knows = readableBy(hello([...HOST_FEATURES, "agent-copilot"]))(digest(["copilot"]));
    expect(workersOf(knows)).toEqual([{ threadId: "t-copilot", agent: "copilot" }]);
  });

  it("reads a digest's budget without Copilot's monthly limits, which its release can't decode", () => {
    const both = [limit("claude", "fiveHour"), limit("copilot", "monthly")];
    const read = readableBy(hello(HOST_FEATURES))(digest(["claude"], both));
    expect(limitsOf(read)).toEqual([limit("claude", "fiveHour")]);
    expect(workersOf(read)).toEqual([{ threadId: "t-claude", agent: "claude" }]);
    const knows = readableBy(hello([...HOST_FEATURES, "agent-copilot"]))(digest(["claude"], both));
    expect(limitsOf(knows)).toEqual(both);
  });
});
