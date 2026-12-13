import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { serializeDigest } from "./digest-text.ts";
import { OrchestrationDigest } from "./orchestration.ts";
import { expectRoundTrip } from "./test-utils.ts";

// What a digest after the first leaves out of its text, because the orchestrator has read it.

const decode = Schema.decodeUnknownSync(OrchestrationDigest);

const row = (threadId: string, state: string, pr?: object) => ({
  feature: "cart",
  projectId: "p1",
  project: "web",
  threadId,
  title: `Cart ${threadId}`,
  state,
  status: "idle",
  pendingRequests: [],
  changedFiles: 0,
  overlapsWith: [],
  userIntervened: false,
  messagesFromOrchestrator: 0,
  ...(pr === undefined ? {} : { pr }),
});

const digest = (extra: object = {}) =>
  decode({
    kind: "orchestration",
    variant: "digest",
    generation: 3,
    workspaceId: "w1",
    workspaceName: "Shop",
    reasons: ["'Cart t2' finished a turn"],
    changes: [],
    reports: [],
    features: [
      {
        feature: "cart",
        state: "working",
        workers: [
          row("t1", "inReview", { repo: "acme/web", number: 12, checks: "pending" }),
          row("t2", "working"),
        ],
      },
    ],
    budget: {
      liveWorkers: 2,
      maxConcurrentWorkers: 10,
      costUsdToday: 0,
      pauseAtPct: 90,
      limits: [
        { agent: "claude", window: "weekly", usedPct: 61 },
        { agent: "codex", window: "fiveHour", usedPct: 93 },
      ],
    },
    notes: [],
    ...extra,
  });

const rowOf = (text: string, thread: string) =>
  text.split("\n").find((line) => line.startsWith("- ") && line.includes(`[thread ${thread}]`));

const budgetLine = (text: string) => text.split("\n").find((each) => each.startsWith("Workers:"))!;

describe("a follow-up digest's text", () => {
  it("folds rows that haven't moved into one line naming each, with no empty heading", () => {
    const folded = digest({ unchanged: ["t1"] });
    expectRoundTrip(OrchestrationDigest, folded);
    const text = serializeDigest(folded);
    expect(rowOf(text, "t1")).toBeUndefined();
    expect(rowOf(text, "t2")).toBeDefined();
    expect(text).toMatch(/^Unchanged since your last digest .*cart \(inReview, web#12\)/m);

    const none = serializeDigest(digest({ unchanged: ["t1", "t2"] }));
    expect(none).not.toContain("Ledger:");
    expect(rowOf(none, "t2")).toBeUndefined();
    expect(none).toContain("cart (working)");
    // A boot reads every row.
    const boot = serializeDigest(digest({ variant: "boot", unchanged: ["t1"] }));
    expect(rowOf(boot, "t1")).toBeDefined();
  });

  it("gives limits only at the pause share; a boot gives them all", () => {
    const later = budgetLine(serializeDigest(digest()));
    expect(later).toContain("Codex 5-hour 93%");
    expect(later).not.toContain("Claude weekly");
    expect(budgetLine(serializeDigest(digest({ variant: "boot" })))).toContain("Claude weekly 61%");
  });

  it("says how to write for the user's return once per absence", () => {
    const first = serializeDigest(digest({ userAwayMinutes: 64 }));
    const again = serializeDigest(digest({ userAwayMinutes: 68, userStillAway: true }));
    expect(again).toContain("1 h 8 min");
    expect(first.length - again.length).toBeGreaterThan(100);
  });
});
