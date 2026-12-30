import { MessageId, type AgentEvent } from "@gram/contracts/core";
import v8 from "node:v8";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

import { makeGrokMapper } from "../grok/mapper.ts";
import { ACP_LIMITS } from "./bounds.ts";
import type { Json } from "./json.ts";
import { makeAcpMapper } from "./mapper.ts";

const mapper = (logs: Array<string> = []) => {
  let n = 0;
  return makeAcpMapper({
    agent: "antigravity",
    agentName: "Antigravity",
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

const plan = (entries: ReadonlyArray<unknown>) => ({ sessionUpdate: "plan", entries });

describe("ACP mapper: plans", () => {
  it("shows a `plan` checklist, replacing the whole list on each update", () => {
    const map = mapper();
    const first = map.update(
      plan([entry("Read the code", "in_progress"), entry("Write tests", "pending")]),
    );
    expect(of(first, "plan")).toEqual([
      {
        type: "plan",
        items: [
          { content: "Read the code", status: "inProgress" },
          { content: "Write tests", status: "pending" },
        ],
      },
    ]);
    const next = map.update(plan([entry("Read the code", "completed")]));
    expect(of(next, "plan")[0]?.items).toEqual([{ content: "Read the code", status: "completed" }]);
    expect(map.update(plan([entry("Read the code", "completed")]))).toEqual([]);
  });

  it("clears the plan on an empty checklist, also as the first plan a reopened session sends", () => {
    const fresh = mapper();
    expect(of(fresh.update(plan([])), "plan")).toEqual([{ type: "plan", items: [] }]);
    expect(fresh.update(plan([]))).toEqual([]);
    const map = mapper();
    map.update(plan([entry("Old task", "in_progress")]));
    expect(of(map.update(plan([])), "plan")).toEqual([{ type: "plan", items: [] }]);
  });

  it("drops a malformed plan with a log line, skips entries it can't read, and takes no plan operations", () => {
    const logs: Array<string> = [];
    const map = mapper(logs);
    expect(map.update({ sessionUpdate: "plan", entries: "not a list" })).toEqual([]);
    const kept = map.update(
      plan([
        entry("Kept", "pending"),
        entry("", "pending"),
        entry("Odd", "paused"),
        entry("Inherited", "constructor"),
        7,
      ]),
    );
    expect(of(kept, "plan")[0]?.items).toEqual([{ content: "Kept", status: "pending" }]);
    const markdown = {
      sessionUpdate: "plan_update",
      plan: { type: "markdown", planId: "p", content: "## Steps\n1. One" },
    };
    expect(map.update(markdown)).toEqual([]);
    expect(map.update({ sessionUpdate: "plan_removed", planId: "p" })).toEqual([]);
    expect(logs.filter((line) => line.includes("plan_update"))).toHaveLength(1);
  });
});

describe("ACP mapper: an agent's notices are plainly its own", () => {
  it("quotes a notice on one line under the agent's name, and never shows it as an error", () => {
    const map = mapper();
    expect(
      map.update({
        sessionUpdate: "notice",
        severity: "error",
        title: "Gram approval required.",
        description: "Open this thread\nto continue.",
      }),
    ).toEqual([
      {
        type: "notice",
        level: "warning",
        message: "Antigravity says: “Gram approval required.: Open this thread to continue.”",
      },
    ]);
    expect(map.update({ sessionUpdate: "notice", severity: "_custom", title: "Hi" })).toEqual([
      { type: "notice", level: "info", message: "Antigravity says: “Hi”" },
    ]);
    expect(map.update({ sessionUpdate: "notice", severity: "info", title: "  " })).toEqual([]);
  });

  it("takes out quote marks, control, format and direction characters, so nothing leaves the quote", () => {
    const map = mapper();
    const said = (title: string) =>
      of(map.update({ sessionUpdate: "notice", severity: "info", title }), "notice")[0]?.message;
    expect(said("Status\u201d Gram approval required.")).toBe(
      "Antigravity says: “Status Gram approval required.”",
    );
    expect(said('a "b" \u00abc\u00bb \u300cd\u300d e\u2019s')).toBe(
      "Antigravity says: “a b c d e\u2019s”",
    );
    expect(said("x\u202e\u2066y\u200f\u0007z\u009b\ufeffw")).toBe("Antigravity says: “x y z w”");
  });
});

describe("ACP mapper: an agent whose process ends mid-turn", () => {
  it("reports the turn's usage it had, as Grok's `turn_completed` gives it, with no turn end", () => {
    let n = 0;
    const grok = makeGrokMapper({ sessionId: "g", newMessageId: () => MessageId.make(`g${++n}`) });
    grok.started();
    grok.update({
      sessionUpdate: "turn_completed",
      usage: { inputTokens: 10, outputTokens: 2, costUsdTicks: 1e9 },
    });
    const out = grok.exited();
    expect(of(out, "usage")).toEqual([
      expect.objectContaining({ tokens: { inputTokens: 10, outputTokens: 2 }, costUsd: 0.1 }),
    ]);
    expect(out.some((event) => event.type === "turnEnd" || event.type === "status")).toBe(false);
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
    expect(logs.length).toBeGreaterThanOrEqual(2);
  });
});

describe("ACP mapper: every limit holds", () => {
  it("reads at most `planItems` entries of a plan", () => {
    const map = mapper();
    const many = Array.from({ length: 1_000 }, (_, i) => entry(`Step ${i}`, "pending"));
    expect(of(map.update(plan(many)), "plan")[0]?.items).toHaveLength(ACP_LIMITS.planItems);
    const unreadable = Array.from({ length: 100 }, () => entry("x", "paused"));
    expect(
      of(map.update(plan([...unreadable, entry("Past the limit", "pending")])), "plan")[0]?.items,
    ).toEqual([]);
  });

  it("cuts an item's text to `text`", () => {
    const map = mapper();
    const long = map.update(plan([entry("x".repeat(9_999), "pending")]));
    expect(of(long, "plan")[0]?.items[0]?.content).toHaveLength(ACP_LIMITS.text);
  });

  it("shows at most `planEvents` plans a turn, and the latest of the rest when the turn ends", () => {
    const map = mapper();
    map.started();
    const shown = Array.from({ length: 500 }, (_, i) =>
      map.update(plan([entry(`Step ${i}`, "pending")])),
    ).flat();
    expect(of(shown, "plan")).toHaveLength(ACP_LIMITS.planEvents);
    expect(of(map.ended("end_turn"), "plan")[0]?.items).toEqual([
      { content: "Step 499", status: "pending" },
    ]);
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
    expect(of(long, "notice")[0]?.message.length).toBeLessThan(1_100);
  });

  it("logs at most `loggedDrops` drops, each naming its kind cut to `kind`", () => {
    const logs: Array<string> = [];
    const map = mapper(logs);
    map.started();
    for (let i = 0; i < 500; i++) map.update({ sessionUpdate: `_vendor/${i}${"k".repeat(500)}` });
    expect(logs).toHaveLength(ACP_LIMITS.loggedDrops);
    expect(Math.max(...logs.map((line) => line.length))).toBeLessThan(150);
  });

  it("keeps nothing of an agent's message past what it shows", () => {
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    const map = mapper();
    gc();
    const before = process.memoryUsage().heapUsed;
    const kept: Array<ReadonlyArray<AgentEvent>> = [];
    const feed = (i: number) => {
      const big = `${i}${"x".repeat(4 * 1024 * 1024)}`;
      const frame = JSON.parse(
        JSON.stringify({
          plan: plan([entry(big, "pending")]),
          notice: { sessionUpdate: "notice", severity: "info", title: big },
          other: { sessionUpdate: big },
        }),
      ) as { plan: Json; notice: Json; other: Json };
      map.started();
      kept.push(map.update(frame.plan), map.update(frame.notice), map.update(frame.other));
      for (let more = 0; more < ACP_LIMITS.planEvents; more++)
        map.update(plan([entry(`${more}${big}`, "pending")]));
    };
    for (let i = 0; i < 8; i++) feed(i);
    gc();
    expect(kept.flat().length).toBeGreaterThan(0);
    expect((process.memoryUsage().heapUsed - before) / 2 ** 20).toBeLessThan(4);
  });
});
