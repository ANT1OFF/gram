import { MessageId, type AgentEvent } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import type { Json } from "./json.ts";
import { makeAcpMapper } from "./mapper.ts";

const mapper = (logs: Array<string> = []) => {
  let n = 0;
  return makeAcpMapper({
    agent: "antigravity",
    sessionId: "s1",
    newMessageId: () => MessageId.make(`m${++n}`),
    toolOf: (update) => ({ name: String(update["title"] ?? "tool"), input: {} }),
    outputOf: () => "",
    refusal: "Declined.",
    log: (line) => logs.push(line),
    now: () => 1_000,
  });
};

const of = <T extends AgentEvent["type"]>(events: ReadonlyArray<AgentEvent>, type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

const entry = (content: string, status: string) => ({ content, priority: "medium", status });

describe("ACP mapper: plans", () => {
  it("shows a `plan` checklist, replacing the whole list on each update", () => {
    const map = mapper();
    const first = map.update({
      sessionUpdate: "plan",
      entries: [entry("Read the code", "in_progress"), entry("Write tests", "pending")],
    });
    expect(of(first, "plan")).toEqual([
      {
        type: "plan",
        items: [
          { content: "Read the code", status: "inProgress" },
          { content: "Write tests", status: "pending" },
        ],
      },
    ]);
    const next = map.update({
      sessionUpdate: "plan",
      entries: [entry("Read the code", "completed")],
    });
    expect(of(next, "plan")[0]?.items).toEqual([{ content: "Read the code", status: "completed" }]);
    expect(
      map.update({ sessionUpdate: "plan", entries: [entry("Read the code", "completed")] }),
    ).toEqual([]);
  });

  it("keeps each identified plan apart, reads a Markdown plan's checklist, and drops a removed one", () => {
    const map = mapper();
    map.update({
      sessionUpdate: "plan_update",
      plan: { type: "items", planId: "a", entries: [entry("Step one", "pending")] },
    });
    const both = map.update({
      sessionUpdate: "plan_update",
      plan: {
        type: "markdown",
        planId: "b",
        content: "## Steps\n- [x] Refactor\n- [ ] Add tests\nSome prose",
        path: "/work/PLAN.md",
      },
    });
    expect(of(both, "plan")[0]?.items).toEqual([
      { content: "Step one", status: "pending" },
      { content: "Refactor", status: "completed" },
      { content: "Add tests", status: "pending" },
    ]);
    const removed = map.update({ sessionUpdate: "plan_removed", planId: "a" });
    expect(of(removed, "plan")[0]?.items).toEqual([
      { content: "Refactor", status: "completed" },
      { content: "Add tests", status: "pending" },
    ]);
    expect(map.update({ sessionUpdate: "plan_removed", planId: "never-sent" })).toEqual([]);
  });

  it("drops a malformed plan with a log line, and skips entries it can't read", () => {
    const logs: Array<string> = [];
    const map = mapper(logs);
    expect(map.update({ sessionUpdate: "plan", entries: "not a list" })).toEqual([]);
    expect(map.update({ sessionUpdate: "plan_update", plan: { type: "items" } })).toEqual([]);
    expect(
      map.update({ sessionUpdate: "plan_update", plan: { type: "graph", planId: "x" } }),
    ).toEqual([]);
    expect(logs).toHaveLength(3);
    const kept = map.update({
      sessionUpdate: "plan",
      entries: [entry("Kept", "pending"), entry("", "pending"), entry("Odd", "paused"), 7],
    });
    expect(of(kept, "plan")[0]?.items).toEqual([{ content: "Kept", status: "pending" }]);
  });
});

describe("ACP mapper: notices, compaction and cost", () => {
  it("shows a notice with its severity, and one of a severity it doesn't know as info", () => {
    const map = mapper();
    expect(
      map.update({
        sessionUpdate: "notice",
        severity: "warning",
        title: "Rate limited",
        description: "Retrying in 30 s",
      }),
    ).toEqual([{ type: "notice", level: "warning", message: "Rate limited: Retrying in 30 s" }]);
    expect(map.update({ sessionUpdate: "notice", severity: "_custom", title: "Hi" })).toEqual([
      { type: "notice", level: "info", message: "Hi" },
    ]);
    expect(map.update({ sessionUpdate: "notice", severity: "info", title: "" })).toEqual([]);
  });

  it("is compacting while a compaction runs, and says when one failed", () => {
    const map = mapper();
    map.update({ sessionUpdate: "usage_update", used: 90_000, size: 100_000 });
    map.started();
    expect(
      map.update({ sessionUpdate: "compaction_update", compactionId: "c1", status: "in_progress" }),
    ).toEqual([
      {
        type: "status",
        status: "compacting",
        compaction: { startedAt: 1_000, preTokens: 90_000 },
      },
    ]);
    expect(
      map.update({ sessionUpdate: "compaction_update", compactionId: "c1", status: "completed" }),
    ).toEqual([{ type: "status", status: "running" }]);
    map.update({ sessionUpdate: "compaction_update", compactionId: "c2", status: "in_progress" });
    expect(
      map.update({
        sessionUpdate: "compaction_update",
        compactionId: "c2",
        status: "failed",
        error: "Too large",
      }),
    ).toEqual([
      { type: "notice", level: "warning", message: "Compaction failed: Too large" },
      { type: "status", status: "running" },
    ]);
    expect(
      map.update({ sessionUpdate: "compaction_update", compactionId: "c3", status: "completed" }),
    ).toEqual([]);
    expect(map.update({ sessionUpdate: "compaction_update", status: "in_progress" })).toEqual([]);
  });

  it("prices the session from `usage_update`'s cumulative US-dollar cost, and no other currency", () => {
    const logs: Array<string> = [];
    const map = mapper(logs);
    map.started();
    map.update({
      sessionUpdate: "usage_update",
      used: 1_200,
      size: 200_000,
      cost: { amount: 0.25, currency: "USD" },
    });
    expect(of(map.ended("end_turn"), "usage")).toEqual([
      {
        type: "usage",
        tokens: { inputTokens: 0, outputTokens: 0 },
        costUsd: 0.25,
        contextTokens: 1_200,
        contextWindow: 200_000,
      },
    ]);
    map.started();
    map.update({
      sessionUpdate: "usage_update",
      used: 1_500,
      size: 200_000,
      cost: { amount: 0.4, currency: "usd" },
    });
    expect(of(map.ended("end_turn"), "usage")[0]?.costUsd).toBe(0.4);
    map.started();
    map.update({
      sessionUpdate: "usage_update",
      used: 1_600,
      size: 200_000,
      cost: { amount: 9, currency: "credits" },
    });
    expect(of(map.ended("end_turn"), "usage")).toEqual([]);
    expect(map.costUsd()).toBe(0.4);
    expect(logs.some((line) => line.includes("US dollars"))).toBe(true);
  });
});

describe("ACP mapper: what it doesn't know", () => {
  it("drops an unknown or malformed update with one log line and still ends the turn", () => {
    const logs: Array<string> = [];
    const map = mapper(logs);
    const weird: ReadonlyArray<Json> = [
      { sessionUpdate: "cursor_update", cursor: 3 },
      { sessionUpdate: "cursor_update", cursor: 4 },
      { nothing: true },
      { sessionUpdate: "compaction_update", compactionId: "c", status: "paused" },
      { sessionUpdate: "usage_update" },
      { sessionUpdate: 12 },
    ];
    const events = [
      ...map.started(),
      ...weird.flatMap((update) => map.update(update)),
      ...map.update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Hi" },
      }),
      ...map.ended("end_turn"),
    ];
    expect(events.filter((event) => event.type !== "chunk")).toEqual([
      { type: "status", status: "running" },
      { type: "turnEnd", reason: "completed" },
      { type: "status", status: "idle" },
    ]);
    expect(logs.filter((line) => line.includes("cursor_update"))).toHaveLength(1);
    expect(logs.length).toBeGreaterThanOrEqual(4);
  });
});
