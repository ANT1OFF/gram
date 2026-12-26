import { describe, expect, it } from "vitest";
import { parseWordFilters, timeBounds, matchesWordFilters } from "./word-filters";
import type { ThreadSummary } from "@gram/contracts";
const now = new Date(2026, 9, 15, 14, 30).getTime();
const workspaces = [
  { id: "w-api", name: "agent-platform" },
  { id: "w-bill", name: "Billing App" },
  { id: "w-open", name: "Open" },
];
describe("go to in words grammar", () => {
  it.each([
    [
      "failing PRs in agent-platform this week",
      [
        { field: "workspace", value: "w-api" },
        { field: "kind", value: "pr" },
        { field: "state", value: "failing" },
        { field: "time", value: "thisWeek" },
      ],
      "",
    ],
    [
      "show threads in BILLING APP today",
      [
        { field: "workspace", value: "w-bill" },
        { field: "kind", value: "thread" },
        { field: "time", value: "today" },
      ],
      "",
    ],
    [
      "merged pull requests last 7 days",
      [
        { field: "kind", value: "pr" },
        { field: "state", value: "merged" },
        { field: "time", value: "last7d" },
      ],
      "",
    ],
    [
      "idle threads ack retry",
      [
        { field: "kind", value: "thread" },
        { field: "state", value: "idle" },
      ],
      "ack retry",
    ],
    ["opening yesterdayish", [], "opening yesterdayish"],
    ["in Open", [{ field: "workspace", value: "w-open" }], ""],
    ["> workers waiting on me", [], "> workers waiting on me"],
    [
      "failing PRs in unknown",
      [
        { field: "kind", value: "pr" },
        { field: "state", value: "failing" },
      ],
      "unknown",
    ],
  ])("parses %s", (query, filters, text) =>
    expect(parseWordFilters(query, workspaces)).toEqual({ filters, text }),
  );

  it("uses local midnight, Monday and exclusive yesterday end", () => {
    expect(timeBounds("thisWeek", now)[0]).toBe(new Date(2026, 9, 12).getTime());
    expect(timeBounds("yesterday", now)).toEqual([
      new Date(2026, 9, 14).getTime(),
      new Date(2026, 9, 15).getTime(),
    ]);
  });

  it.each([
    ["new year", new Date(2026, 0, 1), new Date(2025, 11, 31)],
    ["leap day", new Date(2024, 2, 1), new Date(2024, 1, 29)],
    ["US spring change", new Date(2026, 2, 9), new Date(2026, 2, 8)],
    ["US autumn change", new Date(2026, 10, 2), new Date(2026, 10, 1)],
  ] as const)("includes yesterday up to local midnight across %s", (_case, today, yesterday) => {
    const midnight = today.getTime();
    const matches = (lastActivityAt: number) =>
      matchesWordFilters(
        { thread: { lastActivityAt } } as ThreadSummary,
        "thread",
        [{ field: "time", value: "yesterday" }],
        midnight,
      );
    expect(matches(yesterday.getTime() - 1)).toBe(false);
    expect(matches(yesterday.getTime())).toBe(true);
    expect(matches(midnight - 1)).toBe(true);
    expect(matches(midnight)).toBe(false);
  });

  it("dates asks by their own update rather than unrelated thread activity", () => {
    const summary = { thread: { lastActivityAt: now } } as ThreadSummary;
    expect(
      matchesWordFilters(
        summary,
        "ask",
        [{ field: "time", value: "today" }],
        now,
        now - 7 * 86_400_000,
      ),
    ).toBe(false);
    expect(
      matchesWordFilters(summary, "ask", [{ field: "time", value: "today" }], now, now - 1_000),
    ).toBe(true);
  });
  it("matches live facts, ignores suggested asks and requires known PR recency", () => {
    const summary = {
      thread: { workspaceId: "w-api", lastActivityAt: now },
      status: "idle",
      pendingRequests: [],
      waits: [{ suggested: true }],
      git: { pr: { checks: "failing", state: "OPEN" } },
    } as unknown as ThreadSummary;
    expect(matchesWordFilters(summary, "worker", [{ field: "state", value: "waiting" }], now)).toBe(
      false,
    );
    expect(matchesWordFilters(summary, "pr", [{ field: "state", value: "failing" }], now)).toBe(
      true,
    );
    expect(matchesWordFilters(summary, "pr", [{ field: "time", value: "today" }], now)).toBe(false);
    expect(
      matchesWordFilters(summary, "worker", [{ field: "workspace", value: "other" }], now),
    ).toBe(false);
  });
  it("reads working and idle as the thread's glyph does: work under a resting thread is working", () => {
    const resting = {
      thread: { id: "t", lastActivityAt: now },
      status: "idle",
      pendingRequests: [],
      background: [{ id: "b-1", kind: "shell", command: "bun run check", description: "" }],
    } as unknown as ThreadSummary;
    const state = (value: string) =>
      matchesWordFilters(resting, "thread", [{ field: "state", value }] as never, now);
    expect(state("working")).toBe(true);
    expect(state("idle")).toBe(false);
  });
});
