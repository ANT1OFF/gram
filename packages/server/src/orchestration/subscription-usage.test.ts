import { expect, it } from "vitest";
import { ProfileId, WorkspaceId, serializeDigest, type LimitRecord } from "@gram/contracts";
import { usageNotes, usageWindows, spawnUsageWarning } from "./subscription-usage.ts";
import { holdingLimit, subscriptionLimits } from "./limit-pause.ts";

const now = 10000000;
const reading = (
  agent: LimitRecord["agent"],
  window: string,
  utilization: number,
  quota?: string,
): LimitRecord => ({
  agent,
  window,
  utilization,
  at: now,
  status: utilization === 1 ? "rejected" : "allowed",
  samples: [],
  resetsAt: now + 3600000,
  ...(quota ? { quota, scope: "models" } : {}),
});
const roster = [
  { agent: "antigravity", model: "claude-opus-4" },
  { agent: "antigravity", model: "gemini-pro" },
  { agent: "claude", model: "claude-opus-4" },
  { agent: "claude", model: "claude-sonnet-4" },
  { agent: "codex", model: "gpt-6" },
] as const;
const agents = new Set(roster.map((m) => m.agent));
const records = [
  reading("claude", "seven_day", 0.3),
  reading("claude", "five_hour", 0.6),
  reading("claude", "seven_day", 0.9, "opus"),
  { ...reading("codex", "seven_day", 0.5), creditsBalance: "29300" },
  reading("codex", "five_hour", 0.1),
  reading("antigravity", "seven_day", 0.06, "gemini"),
  reading("antigravity", "five_hour", 0.19, "gemini"),
  reading("antigravity", "seven_day", 0.4, "3p"),
  reading("antigravity", "five_hour", 0.7, "3p"),
];
it("orders each pool by its tightest window and names only its workers", () => {
  const windows = usageWindows(records, agents, now, roster);
  const notes = usageNotes(windows);
  expect(notes).toHaveLength(1);
  const pools = notes[0]!.split(" · ");
  expect(pools).toHaveLength(4);
  for (const variant of ["boot", "digest"] as const) {
    const text = serializeDigest({
      kind: "orchestration",
      variant,
      generation: 2,
      workspaceId: WorkspaceId.make("w"),
      workspaceName: "test",
      reasons: [],
      changes: [],
      reports: [],
      features: [],
      budget: { liveWorkers: 0, maxConcurrentWorkers: 4, costUsdToday: 0 },
      notes,
    });
    expect(text.split("\n").filter((line) => line.includes("Usage: "))).toEqual(
      notes.map((note) => "- " + note),
    );
  }
  expect(pools[0]).toMatch(/Gemini.*6% weekly.*19% 5h/);
  expect(pools[1]).toMatch(/Codex.*50%.*10%.*29300/);
  expect(pools[2]).toContain("Claude/GPT");
  expect(pools[3]).toContain("90% opus");
  expect(windows.find((w) => w.quota === "3p")?.models).toEqual(["antigravity:claude-opus-4"]);
  expect(windows.find((w) => w.quota === "opus")?.models).toEqual(["claude:claude-opus-4"]);
  expect(spawnUsageWarning(records, roster[2], now)).toContain("opus weekly 90%");
  expect(spawnUsageWarning(records, roster[0], now)).toBeUndefined();
});
it("never substitutes zero for stale, missing or gateway-only readings", () => {
  const windows = usageWindows(
    [
      { ...records[0]!, at: now - 3600000 },
      { ...records[1]!, profileId: "p" },
    ],
    new Set(["claude"]),
    now,
  );
  expect(windows.map((w) => w.usedPct)).toEqual([undefined, undefined]);
  expect(windows[0]).toMatchObject({ lastUsedPct: 30, ageHours: 1, freshness: "stale" });
  expect(usageNotes(windows)[0]).toContain("30% (1h ago) stale");
  expect(usageNotes(windows)[0]).toMatch(/stale weekly.*unknown 5h/);
  expect(spawnUsageWarning([], roster[4], now)).toMatch(
    /weekly unknown.*reset unknown.*5h unknown/,
  );
  expect(
    spawnUsageWarning([], { ...roster[4], profileId: ProfileId.make("p") }, now),
  ).toBeUndefined();
});
it("holds only Gemini workers on Gemini exhaustion", () => {
  const spent = reading("antigravity", "five_hour", 1, "gemini");
  expect(
    roster.map((m) =>
      holdingLimit(subscriptionLimits([spent], new Set([m.agent]), now, m.model), 85),
    ),
  ).toEqual([undefined, spent, undefined, undefined, undefined]);
});

it("reports Grok weekly only and keeps Copilot premium separate from chat", () => {
  const windows = usageWindows(
    [reading("grok", "seven_day", 0.4), reading("copilot", "monthly", 0.7, "premium_interactions")],
    new Set(["grok", "copilot"]),
    now,
  );
  expect(windows.map((w) => [w.agent, w.window, w.usedPct, w.models])).toEqual([
    ["grok", "weekly", 40, "agent"],
    ["copilot", "monthly", undefined, "agent"],
    ["copilot", "monthly", 70, "unknown"],
  ]);
});

it("maps Antigravity Opus and Sonnet solely to its third-party pool even when Gemini is spent", () => {
  const models = ["claude-opus-5-5", "claude-sonnet-5-5"].map((model) => ({
    agent: "antigravity" as const,
    model,
  }));
  const readings = records.map((r) =>
    r.quota === "3p" ? r : { ...r, utilization: 1, status: "rejected" as const },
  );
  const windows = usageWindows(readings, agents, now, models);
  for (const model of models) {
    const affected = windows.filter(
      (w) =>
        w.agent === model.agent &&
        (w.models === "agent" || w.models.includes("antigravity:" + model.model)),
    );
    expect(affected.map((w) => [w.quota, w.window])).toEqual([
      ["3p", "weekly"],
      ["3p", "fiveHour"],
    ]);
    expect(spawnUsageWarning(readings, model, now)).toBeUndefined();
  }
});

it("holds only Antigravity Opus in this roster when the third-party pool is rejected", () => {
  const spent = [
    reading("antigravity", "five_hour", 1, "3p"),
    reading("claude", "seven_day", 1, "opus"),
    reading("claude", "seven_day", 1, "sonnet"),
  ];
  for (const model of roster) {
    const applicable = subscriptionLimits(spent, new Set([model.agent]), now, model.model);
    if (model === roster[0]) {
      expect(applicable).toEqual([spent[0]]);
      expect(holdingLimit(applicable, 85)).toBe(spent[0]);
      expect(holdingLimit(applicable, undefined)).toBe(spent[0]);
    } else {
      expect(holdingLimit(applicable, 85)).toBeUndefined();
      expect(holdingLimit(applicable, undefined)).toBeUndefined();
    }
    const advisory = subscriptionLimits(
      [reading("antigravity", "five_hour", 0.7, "3p"), ...spent.slice(1)],
      new Set([model.agent]),
      now,
      model.model,
    );
    expect(holdingLimit(advisory, 85)).toBeUndefined();
    expect(holdingLimit(advisory, undefined)).toBeUndefined();
  }
  expect(spawnUsageWarning(records, roster[0], now, 70)).toContain("5h 70%");
});
