import type { Thread } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { errorDetailData, threadData } from "./thread-data.ts";

const thread = (extra: Record<string, unknown> = {}) =>
  ({
    id: "thread-1",
    title: "Fix the docs",
    model: { agent: "claude", model: "opus" },
    mode: "default",
    parked: false,
    ...extra,
  }) as unknown as Thread;

describe("threadData", () => {
  it("sends why a thread's last turn failed, so a receiver can show it", () => {
    const data = threadData(
      thread({
        lastError: {
          kind: "network",
          retryable: true,
          text: "The machine went away during the turn.",
          at: 7_000,
          machineLost: { machine: "box-1", during: "bun test" },
        },
      }),
    );
    expect(data["lastError"]).toEqual({
      text: "The machine went away during the turn.",
      kind: "network",
      retryable: true,
      at: 7_000,
      machineLost: "box-1",
    });
  });

  it("sends none for a thread whose turns didn't fail, which clears an earlier one", () => {
    expect(threadData(thread())).not.toHaveProperty("lastError");
  });

  it("sends the permission mode, and the effort only when one is chosen", () => {
    expect(threadData(thread())).toMatchObject({ mode: "default" });
    expect(threadData(thread())).not.toHaveProperty("effort");
    const chosen = { agent: "claude", model: "opus", variant: "high" };
    expect(threadData(thread({ mode: "plan", model: chosen }))).toMatchObject({
      mode: "plan",
      effort: "high",
    });
  });

  it("sends the agent's own session once it has one", () => {
    expect(threadData(thread({ agentSessionId: "session-1" }))).toMatchObject({
      agentSessionId: "session-1",
    });
    expect(threadData(thread())).not.toHaveProperty("agentSessionId");
  });

  it("names the machine a worker was put on, and none once it is back on its orchestrator's", () => {
    const spawnedBy = { threadId: "lead", feature: "docs" };
    expect(
      threadData(thread({ spawnedBy: { ...spawnedBy, placement: { machine: "box-1" } } })),
    ).toMatchObject({ spawnedByThreadId: "lead", machine: "box-1" });
    expect(threadData(thread({ spawnedBy }))).not.toHaveProperty("machine");
  });
});

describe("errorDetailData", () => {
  it("sends why a thread is in error, on one line and without a secret in it", () => {
    const token = `ghp_${"a".repeat(36)}`;
    const data = errorDetailData(
      "error",
      `agent session ended:\n  spawn failed with token=${token}`,
    );
    expect(data["detail"]).toMatch(/^agent session ended: spawn failed/);
    expect(data["detail"]).not.toContain(token);
    expect(String(data["detail"])).not.toContain("\n");
  });

  it("sends nothing for a thread that isn't in error", () => {
    expect(errorDetailData("running", "Reading files")).toEqual({});
  });
});
