import { MessageId, type AgentEvent } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { ACP_LIMITS } from "./bounds.ts";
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
  });
};

const of = <T extends AgentEvent["type"]>(events: ReadonlyArray<AgentEvent>, type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

const entry = (content: string, status: string) => ({ content, priority: "medium", status });

const sixty = (name: string) =>
  Array.from({ length: 60 }, (_, i) => entry(`${name} ${i}`, "pending"));

const itemsPlan = (planId: string, entries: ReadonlyArray<unknown>) => ({
  sessionUpdate: "plan_update",
  plan: { type: "items", planId, entries },
});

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
    map.update(itemsPlan("a", [entry("Step one", "pending")]));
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
      entries: [
        entry("Kept", "pending"),
        entry("", "pending"),
        entry("Odd", "paused"),
        entry("Inherited", "constructor"),
        7,
      ],
    });
    expect(of(kept, "plan")[0]?.items).toEqual([{ content: "Kept", status: "pending" }]);
  });
});

describe("ACP mapper: notices and cost", () => {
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
    expect(logs.length).toBeGreaterThanOrEqual(3);
  });
});

describe("ACP mapper: every limit holds", () => {
  it("reads at most `planItems` entries of a plan, and shows at most as many in all", () => {
    const map = mapper();
    const many = Array.from({ length: 1_000 }, (_, i) => entry(`Step ${i}`, "pending"));
    expect(of(map.update({ sessionUpdate: "plan", entries: many }), "plan")[0]?.items).toHaveLength(
      ACP_LIMITS.planItems,
    );
    const split = mapper();
    split.update(itemsPlan("a", sixty("A")));
    const combined = split.update(itemsPlan("b", sixty("B")));
    expect(of(combined, "plan")[0]?.items).toHaveLength(ACP_LIMITS.planItems);
  });

  it("reads at most `markdownLines` lines of a Markdown plan", () => {
    const map = mapper();
    const prose = "prose\n".repeat(2_500);
    const update = map.update({
      sessionUpdate: "plan_update",
      plan: { type: "markdown", planId: "m", content: `${prose}- [ ] Hidden` },
    });
    expect(of(update, "plan")).toEqual([]);
  });

  it("cuts an item's text, and refuses a plan id, past `text`", () => {
    const map = mapper();
    const long = map.update({
      sessionUpdate: "plan",
      entries: [entry("x".repeat(9_999), "pending")],
    });
    expect(of(long, "plan")[0]?.items[0]?.content).toHaveLength(ACP_LIMITS.text);
    expect(map.update(itemsPlan("i".repeat(600), [entry("A", "pending")]))).toEqual([]);
  });

  it("keeps at most `plans` plans", () => {
    const logs: Array<string> = [];
    const map = mapper(logs);
    for (let i = 0; i < 40; i++) map.update(itemsPlan(`p${i}`, [entry(`Plan ${i}`, "pending")]));
    map.started();
    const shown = map.update(itemsPlan("p0", [entry("Plan 0 again", "pending")]));
    expect(of(shown, "plan")[0]?.items).toHaveLength(ACP_LIMITS.plans);
    expect(logs.some((line) => line.includes("as many plans"))).toBe(true);
  });

  it("shows at most `planEvents` plan changes a turn, and more after the next starts", () => {
    const map = mapper();
    map.started();
    const shown = Array.from({ length: 500 }, (_, i) =>
      map.update({ sessionUpdate: "plan", entries: [entry(`Step ${i}`, "pending")] }),
    ).flat();
    expect(of(shown, "plan")).toHaveLength(ACP_LIMITS.planEvents);
    map.ended("end_turn");
    map.started();
    expect(
      of(map.update({ sessionUpdate: "plan", entries: [entry("Next", "pending")] }), "plan"),
    ).toHaveLength(1);
  });

  it("shows at most `notices` notices a turn, each cut to `notice`", () => {
    const map = mapper();
    map.started();
    const shown = Array.from({ length: 500 }, (_, i) =>
      map.update({ sessionUpdate: "notice", severity: "info", title: `N${i}` }),
    ).flat();
    expect(shown).toHaveLength(ACP_LIMITS.notices);
    map.ended("end_turn");
    map.started();
    const long = map.update({
      sessionUpdate: "notice",
      severity: "info",
      title: "t".repeat(9_999),
    });
    expect(of(long, "notice")[0]?.message).toHaveLength(ACP_LIMITS.notice);
  });

  it("reads no price past `costUsd`", () => {
    const map = mapper();
    map.started();
    map.update({
      sessionUpdate: "usage_update",
      used: 10,
      size: 100,
      cost: { amount: 5_000_000, currency: "USD" },
    });
    expect(of(map.ended("end_turn"), "usage")).toEqual([]);
  });

  it("reads only whole, safe context counts", () => {
    const map = mapper();
    map.started();
    map.update({
      sessionUpdate: "usage_update",
      used: 1.5,
      size: 2 ** 60,
      cost: { amount: 1, currency: "USD" },
    });
    const [usage] = of(map.ended("end_turn"), "usage");
    expect(usage).not.toHaveProperty("contextTokens");
    expect(usage).not.toHaveProperty("contextWindow");
  });

  it("logs at most `loggedDrops` drops, each naming its kind cut to `kind`", () => {
    const logs: Array<string> = [];
    const map = mapper(logs);
    map.started();
    for (let i = 0; i < 500; i++) map.update({ sessionUpdate: `_vendor/${i}${"k".repeat(500)}` });
    expect(logs).toHaveLength(ACP_LIMITS.loggedDrops);
    expect(Math.max(...logs.map((line) => line.length))).toBeLessThan(150);
  });
});
