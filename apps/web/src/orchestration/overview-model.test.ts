import type { FeatureCard, FeatureCardWorker, ThreadId, WorkspaceId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { ANSWERED } from "./rail-model";
import {
  handedOverItems,
  answeredCards,
  ASKS_YOU,
  foldByKey,
  foldedSummaryText,
  nowLineShown,
  orchestratorHover,
  orchestratorLine,
  overviewFeatures,
  overviewItems,
  placedAtOnce,
  rowTones,
  overviewState,
  plainActivity,
  plainRunning,
  reuseOverviewFeatures,
  overviewSummary,
  stateWordShown,
  rowTone,
  tileWorking,
  steplessLine,
  edgeWords,
  featureAddsToTitle,
  waitShort,
  workLineText,
  workspaceWorkersText,
  type OverviewWorkerRow,
} from "./overview-model";

const ws = "ws-1" as WorkspaceId;

const worker = (id: string, over: Partial<FeatureCardWorker> = {}): FeatureCardWorker => ({
  threadId: id as ThreadId,
  title: id,
  project: "api",
  state: "working",
  station: "working",
  now: "running tests",
  prs: [],
  overlapsWith: [],
  overlapFiles: [],
  ...over,
});

const card = (feature: string, workers: FeatureCardWorker[], updatedAt = 1): FeatureCard => ({
  workspaceId: ws,
  feature,
  station: "working",
  version: 1,
  workers,
  createdAt: updatedAt,
  updatedAt,
});

const pr = { repo: "acme/api", number: 212, state: "open" as const, checks: "passing" as const };

describe("answeredCards", () => {
  it("says a worker answered here as answered on its card, its state no longer asking", () => {
    const cards = [
      card("refunds", [
        worker("refund", { state: "needsUser", now: "asks you" }),
        worker("other", { state: "needsUser", now: "asks you" }),
      ]),
      card("footer", [worker("footer", { state: "merged", now: "merged as #312" })]),
    ];
    const next = answeredCards(cards, new Set(["refund" as ThreadId]));
    expect(next[0]!.workers.map((each) => [each.now, each.state])).toEqual([
      [ANSWERED, "working"],
      ["asks you", "needsUser"],
    ]);
    // A card none of whose workers was answered is the same card.
    expect(next[1]).toBe(cards[1]);
    expect(answeredCards(cards, new Set())).toBe(cards);
  });

  it("is what the sidebar's row says and how its dot reads once answered", () => {
    const [feature] = overviewFeatures(
      answeredCards(
        [card("refunds", [worker("refund", { state: "needsUser", now: "asks you" })])],
        new Set(["refund" as ThreadId]),
      ),
      new Map(),
    );
    const row = feature!.rows[0]!;
    expect(row.now).toBe(ANSWERED);
    expect(rowTone(row, { status: "needsInput", working: false })).toBe("working");
  });
});

describe("overviewFeatures", () => {
  it("lists each card's live workers in the card's order, with the card's station, now line and PR", () => {
    const groups = overviewFeatures(
      [
        card("mail-trigger", [
          worker("endpoint", { station: "review", state: "inReview", now: "in review", prs: [pr] }),
          worker("queue"),
          worker("schema", { station: "merged", state: "merged", now: "merged 09:20" }),
        ]),
        card("tooling", [worker("uv", { station: "merged", state: "merged" })]),
        card("docs-refresh", [
          worker("guide", { flag: "error", now: "build failed" }),
          worker("old", { state: "archived" }),
          worker("sent", { state: "delivered" }),
        ]),
      ],
      new Map(),
    );
    // A feature with no live worker isn't listed; finished and parked workers leave it.
    expect(groups.map((group) => group.feature)).toEqual(["mail-trigger", "docs-refresh"]);
    expect(groups[0]?.rows.map((row) => row.threadId)).toEqual(["endpoint", "queue"]);
    expect(groups[0]?.rows[0]).toMatchObject({
      now: "in review",
      station: "review",
      stationLabel: "Review",
      failed: false,
      askKey: undefined,
      pr,
    });
    expect(groups[0]).toMatchObject({ station: "working", held: [] });
    expect(groups[1]?.rows).toEqual([
      expect.objectContaining({ threadId: "guide", now: "build failed", failed: true }),
    ]);
    expect(groups.flatMap((group) => group.rows)).toHaveLength(3);
  });

  it("says a worker asks you while an ask of its waits in the stack, keeping the ask's key", () => {
    const [group] = overviewFeatures(
      [card("mail-trigger", [worker("form", { now: "editing code" }), worker("queue")])],
      new Map([["form" as ThreadId, "ask-key-1"]]),
    );
    expect(group?.rows[0]).toMatchObject({ now: ASKS_YOU, askKey: "ask-key-1" });
    expect(group?.rows[1]).toMatchObject({ now: "running tests", askKey: undefined });
  });

  it("marks the workers the user holds", () => {
    const [group] = overviewFeatures(
      [card("mail-trigger", [worker("form"), worker("queue")])],
      new Map(),
      undefined,
      [],
      new Set(["queue" as ThreadId]),
    );
    expect(group?.rows.map((each) => each.held)).toEqual([false, true]);
  });

  it("is empty with no cards", () => {
    expect(overviewFeatures([], new Map())).toEqual([]);
  });

  it("leaves out a worker its ledger no longer has, so a merged and cleaned-up worker isn't working", () => {
    // Its PR merged and its worktree was cleaned up: closed, so the ledger has let go of it, but
    // its card keeps it as it last was, still inReview, with its stale now line.
    const cleaned = worker("usage", {
      state: "inReview",
      station: "review",
      now: "#211 head e7c7c0b3",
      prs: [{ ...pr, number: 211, state: "merged" }],
    });
    expect(overviewFeatures([card("usage-page-design", [cleaned])], new Map(), new Map())).toEqual(
      [],
    );

    // With a live sibling, the feature is that one's, at its station, not the closed worker's.
    const [group] = overviewFeatures(
      [
        card("usage-page-design", [
          worker("briefed", { state: "briefed", station: "briefed", now: "briefed" }),
          cleaned,
          worker("icons", { state: "inReview", station: "review", prs: [pr] }),
        ]),
      ],
      new Map(),
      new Map([["icons" as ThreadId, false]]),
    );
    expect(group).toMatchObject({
      station: "review",
      rows: [expect.objectContaining({ threadId: "icons" })],
    });
    expect(group?.rows).toHaveLength(1);
  });

  it("draws every card worker when no ledger is read yet", () => {
    const [group] = overviewFeatures(
      [card("usage-page-design", [worker("usage", { state: "inReview", station: "review" })])],
      new Map(),
      undefined,
    );
    expect(group?.rows.map((row) => row.threadId)).toEqual(["usage"]);
  });

  it("keeps a running worker its card has as delivered, and one no card has yet, at work", () => {
    const running = [
      { threadId: "cut" as ThreadId, title: "Cut stable 0.1.0", feature: "stable-delivery" },
      { threadId: "fresh" as ThreadId, title: "Probe losses", feature: "arb-losses" },
    ];
    const groups = overviewFeatures(
      [
        card("stable-delivery", [
          worker("cut", { state: "delivered", station: "merged", now: "delivered" }),
          worker("done", { state: "delivered", station: "merged" }),
        ]),
      ],
      new Map(),
      // The ledger has neither: a running worker is live whatever the ledger and card say.
      new Map(),
      running,
    );
    expect(groups.map((group) => group.feature)).toEqual(["stable-delivery", "arb-losses"]);
    expect(groups[0]).toMatchObject({
      station: "working",
      rows: [expect.objectContaining({ threadId: "cut", station: "working", now: "working" })],
    });
    expect(groups[0]?.rows).toHaveLength(1);
    expect(groups[1]).toMatchObject({
      station: "working",
      rows: [expect.objectContaining({ threadId: "fresh", title: "Probe losses", now: "working" })],
    });
  });

  it("lists a running worker once, under its card's feature when the card has it live", () => {
    const groups = overviewFeatures(
      [card("mail-trigger", [worker("queue")])],
      new Map(),
      undefined,
      [
        { threadId: "queue" as ThreadId, title: "queue", feature: "mail-trigger" },
        { threadId: "form" as ThreadId, title: "form", feature: "mail-trigger" },
      ],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.rows.map((row) => row.threadId)).toEqual(["queue", "form"]);
  });

  it("keeps a feature whose only entry is a held brief, with the brief", () => {
    const held = {
      id: "h1",
      title: "Page the registry list",
      project: "web",
      agent: "claude",
      window: "fiveHour" as const,
      usedPct: 92,
      until: 2_000,
    };
    const groups = overviewFeatures(
      [{ ...card("registry-paging", [worker("old", { state: "archived" })]), held: [held] }],
      new Map(),
    );
    expect(groups).toEqual([expect.objectContaining({ feature: "registry-paging", rows: [] })]);
    expect(groups[0]?.held).toEqual([held]);
  });
});

const row = (over: Partial<OverviewWorkerRow> = {}): OverviewWorkerRow => ({
  threadId: "w" as ThreadId,
  title: "w",
  state: "working",
  now: "running tests",
  station: "working",
  stationLabel: "Working",
  failed: false,
  askKey: undefined,
  pr: undefined,
  prs: [],
  held: false,
  ...over,
});

describe("rowTone", () => {
  it("is working while its turn, or work under it, runs, whatever its card's station", () => {
    expect(rowTone(row(), { status: "running", working: true })).toBe("working");
    expect(rowTone(row(), { status: "starting", working: true })).toBe("working");
    // A background shell under a thread at rest.
    expect(rowTone(row({ activity: "idle" }), { status: "idle", working: true })).toBe("working");
    expect(rowTone(row({ station: "checks" }), { status: "running", working: true })).toBe(
      "working",
    );
  });

  it("says the ledger's activity at rest, and an ask or a failure over everything", () => {
    expect(rowTone(row(), { status: "idle", working: false })).toBe("idle");
    expect(rowTone(row({ activity: "automation" }), { status: "idle", working: false })).toBe(
      "waiting",
    );
    expect(rowTone(row({ activity: "attention" }), { status: "idle", working: false })).toBe(
      "attention",
    );
    expect(rowTone(row({ askKey: "ask-1" }), { status: "running", working: true })).toBe("needs");
    expect(rowTone(row(), { status: "needsInput", working: false })).toBe("needs");
    expect(rowTone(row({ failed: true }), { status: "running", working: true })).toBe("error");
  });

  it("gives a worker running again after its card had it merged the working tone", () => {
    const [feature] = overviewFeatures(
      [card("release", [worker("tag", { station: "merged", state: "merged" })])],
      new Map(),
      undefined,
      [{ threadId: "tag" as ThreadId, title: "tag", feature: "release" }],
    );
    expect(rowTone(feature!.rows[0]!, { status: "running", working: true })).toBe("working");
  });
});

describe("steplessLine", () => {
  it("drops the plan's step count from a row, keeping what it does", () => {
    expect(steplessLine("Step 2 of 4 · Reading code")).toBe("Reading code");
    expect(steplessLine("Step 12 of 12 · Running a command")).toBe("Running a command");
    expect(steplessLine("Step 1 of 3")).toBe("Working");
  });

  it("leaves every other line as it is", () => {
    expect(steplessLine("Next: open the PR")).toBe("Next: open the PR");
    expect(steplessLine("Reading code")).toBe("Reading code");
    expect(steplessLine("Waiting on CI · #69")).toBe("Waiting on CI · #69");
    expect(steplessLine("Steps 2 of 4 left")).toBe("Steps 2 of 4 left");
  });
});

describe("workLineText", () => {
  const next = { phase: "next", text: "Next: Prepare release PR #347" } as const;

  it("says the plan's headline, else what the thread runs", () => {
    expect(workLineText(next, 2_000, undefined, "Running bun test")).toBe(
      "Next: Prepare release PR #347",
    );
    expect(workLineText(undefined, undefined, undefined, "Running bun test")).toBe(
      "Running bun test",
    );
    expect(workLineText({ phase: "needsYou", text: "Approve: git push" }, 0, undefined, "x")).toBe(
      "x",
    );
  });

  it("takes a report newer than the plan's next step over it", () => {
    const report = { at: 3_000, nextStep: "Merge #347 once CI is green" };
    expect(workLineText(next, 2_000, report, undefined)).toBe("Next: Merge #347 once CI is green");
    const followUp = { phase: "followUp", text: "Follow-up after #340 · Prepare" } as const;
    expect(workLineText(followUp, 2_000, report, undefined)).toBe(
      "Next: Merge #347 once CI is green",
    );
    // Without a next step of its own, the report leaves what it runs.
    expect(workLineText(next, 2_000, { at: 3_000 }, "Running bun run check")).toBe(
      "Running bun run check",
    );
    // A plan written after the report stands.
    expect(workLineText(next, 4_000, report, undefined)).toBe("Next: Prepare release PR #347");
    // Other headlines are facts, not the plan's step.
    const ci = { phase: "waitingCi", text: "Waiting on CI · #347" } as const;
    expect(workLineText(ci, 2_000, report, undefined)).toBe("Waiting on CI · #347");
  });
});

describe("nowLineShown", () => {
  it("drops a now line that only says what the dot does, for an ask, a failure or nothing else", () => {
    for (const now of ["working", "briefed", "in review", "idle"]) {
      expect(nowLineShown({ now, askKey: undefined, failed: false }), now).toBe(false);
    }
    for (const now of ["running tests", "checks failing", "ready to merge", "blocked"]) {
      expect(nowLineShown({ now, askKey: undefined, failed: false }), now).toBe(true);
    }
    expect(nowLineShown({ now: "working", askKey: "ask-1", failed: false })).toBe(true);
    expect(nowLineShown({ now: "working", askKey: undefined, failed: true })).toBe(true);
  });
});

describe("a workspace's line", () => {
  it("words its state: paused over all, then parked, working, in review, else idle", () => {
    expect(overviewState("working", true)).toBe("paused");
    expect(overviewState("parked", false)).toBe("parked");
    expect(overviewState("working", false)).toBe("working");
    expect(overviewState("inReview", false)).toBe("in review");
    expect(overviewState("needsYou", false)).toBe("idle");
    expect(overviewState("idle", false)).toBe("idle");
    expect(overviewState(undefined, false)).toBe("idle");
  });

  it("has one dot whatever its workers, never amber: held, working, else idle", () => {
    // Its count is the line's one amber marker, so an ask leaves the dot to what it does.
    expect(orchestratorLine("working", { working: 2, asks: 1 })).toEqual({
      dot: "bg-status-working",
      pulse: false,
    });
    expect(orchestratorLine("idle", { working: 0, asks: 1 })).toEqual({
      dot: "bg-status-idle",
      pulse: false,
    });
    expect(orchestratorLine("working", { working: 2, asks: 0 })).toEqual({
      dot: "bg-status-working",
      pulse: true,
    });
    // The orchestrator works itself, with no worker at work.
    expect(orchestratorLine("working", { working: 0, asks: 0 })).toMatchObject({ pulse: true });
    // Workers at work while the state word still holds idle say so in the dot.
    expect(orchestratorLine("idle", { working: 1, asks: 0 })).toMatchObject({
      dot: "bg-status-working",
    });
    expect(orchestratorLine("idle", { working: 0, asks: 0 })).toEqual({
      dot: "bg-status-idle",
      pulse: false,
    });
    expect(orchestratorLine("paused", { working: 1, asks: 0 })).toEqual({
      dot: "border border-dashed border-muted-foreground bg-transparent",
      pulse: false,
    });
  });

  it("keeps a state word on the line only while the orchestrator doesn't work", () => {
    expect(stateWordShown("paused")).toBe(true);
    expect(stateWordShown("parked")).toBe(true);
    expect(stateWordShown("working")).toBe(false);
    expect(stateWordShown("in review")).toBe(false);
    expect(stateWordShown("idle")).toBe(false);
  });

  it("leaves its workers, who works, its state and its slots to the hover", () => {
    expect(orchestratorHover("working", { live: 7, working: 1, asks: 5 }, "6 of 8 · 1 held")).toBe(
      "7 workers · 1 working · 5 need you · Worker slots 6 of 8 · 1 held",
    );
    // The orchestrator works itself: the count doesn't say so, the word does.
    expect(orchestratorHover("working", { live: 2, working: 0, asks: 0 }, "2 of 8")).toBe(
      "working · 2 workers · Worker slots 2 of 8",
    );
    expect(orchestratorHover("paused", { live: 1, working: 1, asks: 1 }, undefined)).toBe(
      "paused · 1 worker · 1 working · 1 needs you",
    );
    expect(orchestratorHover("idle", { live: 0, working: 0, asks: 0 }, undefined)).toBe(
      "idle · 0 workers",
    );
  });

  it("sums a folded workspace up in what it has, else its state", () => {
    expect(overviewSummary("working", { working: 2, asks: 1 })).toBe("2 working · 1 ask");
    expect(overviewSummary("working", { working: 1, asks: 3 })).toBe("1 working · 3 asks");
    expect(overviewSummary("idle", { working: 0, asks: 2 })).toBe("2 asks");
    expect(overviewSummary("idle", { working: 0, asks: 0 })).toBe("idle");
    expect(overviewSummary("in review", { working: 0, asks: 0 })).toBe("in review");
    expect(overviewSummary("paused", { working: 1, asks: 0 })).toBe("paused · 1 working");
  });
});

/** A ledger with one feature of `workers`, each by its thread and state. */
/** A key press, with any modifiers in `mods`. */
const key = (
  k: string,
  mods: Partial<Record<"altKey" | "metaKey" | "ctrlKey" | "shiftKey", boolean>> = {},
) => ({ key: k, altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, ...mods });

describe("an orchestrator's line", () => {
  it("says what it hides in words: its workers, how many work, what needs you", () => {
    expect(foldedSummaryText({ live: 3, working: 1, asks: 2 })).toBe(
      "3 workers · 1 working · 2 need you",
    );
    expect(foldedSummaryText({ live: 1, working: 0, asks: 1 })).toBe("1 worker · 1 needs you");
    expect(foldedSummaryText({ live: 0, working: 0, asks: 0 })).toBe("0 workers");
  });

  it("says its workers in the few words its row's edge has room for", () => {
    expect(workspaceWorkersText({ live: 4, working: 3, inTab: false })).toBe("3 working");
    expect(workspaceWorkersText({ live: 1, working: 0, inTab: false })).toBe("1 worker");
    expect(workspaceWorkersText({ live: 4, working: 0, inTab: false })).toBe("4 workers");
    expect(workspaceWorkersText({ live: 7, working: 2, inTab: true })).toBe("7 in Workers");
  });

  it("leaves a wait's word to the hollow dot beside it", () => {
    expect(waitShort("Waiting · checks on #69")).toBe("checks on #69");
    expect(waitShort("Waiting")).toBe("Waiting");
    expect(waitShort("Paused · resets 14:00")).toBe("Paused · resets 14:00");
    expect(waitShort("Under your control")).toBe("held by you");
  });

  it("names a worker's feature on its card only where its title doesn't already say it", () => {
    expect(
      featureAddsToTitle("composer-model-name-mode-icons", "Composer: model name and mode icons"),
    ).toBe(false);
    expect(featureAddsToTitle("Sidebar-Status", "Sidebar status fit")).toBe(false);
    expect(featureAddsToTitle("routine-flake", "Event-routines flake is back")).toBe(true);
    expect(featureAddsToTitle("release-2.4", "Cut the release")).toBe(true);
  });

  it("says a line too long for a row's edge in the words that fit it", () => {
    expect(edgeWords("stopped on an error")).toBe("failed");
    expect(edgeWords("Under your control")).toBe("held by you");
    expect(edgeWords("asks you")).toBe("asks you");
    expect(edgeWords("tests 38/52")).toBe("tests 38/52");
  });

  it("folds on ← while open and opens on → while folded, as a tree row does", () => {
    expect(foldByKey(key("ArrowLeft"), false)).toBe(true);
    expect(foldByKey(key("ArrowRight"), true)).toBe(false);
    // Already where the key would take it: the key is left to the overview.
    expect(foldByKey(key("ArrowLeft"), true)).toBeUndefined();
    expect(foldByKey(key("ArrowRight"), false)).toBeUndefined();
    expect(foldByKey(key("ArrowDown"), false)).toBeUndefined();
    expect(foldByKey(key("Enter"), true)).toBeUndefined();
    for (const mod of ["altKey", "metaKey", "ctrlKey", "shiftKey"] as const) {
      expect(foldByKey(key("ArrowLeft", { [mod]: true }), false)).toBeUndefined();
    }
  });
});

describe("tileWorking", () => {
  it("rings a tile while its orchestrator works, asks or not, and not while it rests", () => {
    expect(tileWorking("working", 0)).toBe(true);
    expect(tileWorking("idle", 2)).toBe(true);
    expect(tileWorking("idle", 0)).toBe(false);
    expect(tileWorking("paused", 2)).toBe(false);
    expect(tileWorking("parked", 1)).toBe(false);
    expect(tileWorking("in review", 0)).toBe(false);
  });
});

describe("overviewItems", () => {
  it("lists the workers straight under the orchestrator, needs you first, then working, then waiting", () => {
    const held = {
      id: "held-1",
      title: "Refresh docs",
      project: "docs",
      agent: "codex",
      window: "fiveHour" as const,
      usedPct: 85,
      until: 5_000,
    };
    const features = overviewFeatures(
      [
        card("release", [
          worker("idle", { state: "inReview", station: "review", now: "in review" }),
          worker("ci", { state: "inReview", station: "review" }),
        ]),
        card("docs", [worker("asker"), worker("busy")]),
        { ...card("later", []), held: [held] },
      ],
      new Map([["asker" as ThreadId, "ask-1"]]),
      undefined,
      [],
      new Set(),
      {},
      new Map(),
      { ci: "waiting", busy: "working", idle: "idle" },
    );
    const items = overviewItems(features);
    expect(
      items.map((item) => (item.kind === "worker" ? item.row.threadId : `held:${item.held.id}`)),
    ).toEqual(["asker", "busy", "ci", "idle", "held:held-1"]);
    // Each keeps its feature, for its hover card.
    expect(items[0]).toMatchObject({ kind: "worker", feature: "docs" });
  });

  it("keeps the cards' order within a tone", () => {
    const features = overviewFeatures(
      [card("a", [worker("one")]), card("b", [worker("two")]), card("c", [worker("three")])],
      new Map(),
    );
    expect(
      overviewItems(features).map((item) => (item.kind === "worker" ? item.row.threadId : "")),
    ).toEqual(["one", "two", "three"]);
  });
});

const atRest = (tones: Record<string, "working" | "idle">) =>
  overviewFeatures(
    [card("a", [worker("one"), worker("two"), worker("three")])],
    new Map(),
    undefined,
    [],
    new Set(),
    {},
    new Map(),
    tones,
  );
const threadOrder = (items: ReturnType<typeof overviewItems>) =>
  items.map((item) => (item.kind === "worker" ? item.row.threadId : ""));

describe("where a worker stands between turns", () => {
  it("goes by the tone it was placed by, not the one its dot shows this instant", () => {
    const working = atRest({ one: "working", two: "working", three: "idle" });
    const placed = rowTones(working);
    const resting = atRest({ one: "idle", two: "working", three: "idle" });
    // Its row says idle at once, and by that alone it would drop under the ones at work.
    expect(rowTones(resting).get("one" as ThreadId)).toBe("idle");
    expect(threadOrder(overviewItems(resting))).toEqual(["two", "one", "three"]);
    expect(threadOrder(overviewItems(resting, (each) => placed.get(each.threadId)!))).toEqual([
      "one",
      "two",
      "three",
    ]);
  });

  it("moves at once only to need you, and back to work once answered", () => {
    expect(placedAtOnce("working", "needs")).toBe(true);
    expect(placedAtOnce("idle", "error")).toBe(true);
    expect(placedAtOnce("needs", "working")).toBe(true);
    expect(placedAtOnce("working", "idle")).toBe(false);
    expect(placedAtOnce("idle", "working")).toBe(false);
    expect(placedAtOnce("working", "waiting")).toBe(false);
  });
});

describe("the hand-over to the right pane", () => {
  it("keeps only the workers that need you under the orchestrator's line, and says where the rest are", () => {
    const held = {
      id: "held-1",
      title: "Refresh docs",
      project: "docs",
      agent: "codex",
      window: "fiveHour" as const,
      usedPct: 85,
      until: 5_000,
    };
    const features = overviewFeatures(
      [
        card("docs", [worker("asker"), worker("busy"), worker("failing")]),
        card("release", [worker("ci", { state: "inReview", station: "review" })]),
        { ...card("later", []), held: [held] },
      ],
      new Map([["asker" as ThreadId, "ask-1"]]),
      undefined,
      [],
      new Set(),
      {},
      new Map(),
      { busy: "working", ci: "waiting", failing: "needs" },
    );
    const kept = handedOverItems(overviewItems(features));
    // An ask waiting in the stack, or a tone that says it needs you: nothing else, no held brief.
    expect(kept.map((item) => (item.kind === "worker" ? item.row.threadId : "held"))).toEqual([
      "asker",
      "failing",
    ]);
    expect(workspaceWorkersText({ live: 4, working: 1, inTab: true })).toBe("4 in Workers");
    // An embedding app's word for them.
    expect(workspaceWorkersText({ live: 4, working: 1, inTab: true, word: "Team" })).toBe(
      "4 in Team",
    );
  });
});

describe("plain status lines", () => {
  it("says what kind of thing a thread runs, never the command or a path", () => {
    expect(plainActivity("Running grep -n 'needle' apps/web/package.json")).toBe(
      "Running a command",
    );
    expect(plainActivity("Running cd /tmp/[project] && sed -n 1,70p src/a.ts")).toBe(
      "Running a command",
    );
    expect(plainActivity("Reading …/[scratch]/notes.md")).toBe("Reading code");
    expect(plainActivity("Editing src/a.ts")).toBe("Editing code");
    expect(plainActivity("Running bun run test")).toBe("Running tests");
    expect(plainActivity("Thinking")).toBe("Thinking");
    expect(plainActivity("Using gram: list_threads")).toBe("Using gram");
  });

  it("says work under a resting thread without listing what each one runs", () => {
    expect(plainRunning("Running: a background shell")).toBe("Running a background shell");
    expect(plainRunning("Running: 2 shells and a subagent")).toBe(
      "Running 2 shells and a subagent",
    );
  });
});

describe("reuseOverviewFeatures", () => {
  it("preserves unchanged worker row references when a sibling worker updates", () => {
    const first = overviewFeatures(
      [card("f1", [worker("w1", { now: "reading" }), worker("w2", { now: "testing" })])],
      new Map(),
    );
    const same = reuseOverviewFeatures(
      first,
      overviewFeatures(
        [card("f1", [worker("w1", { now: "reading" }), worker("w2", { now: "testing" })])],
        new Map(),
      ),
    );
    expect(same).toBe(first);

    const updated = reuseOverviewFeatures(
      first,
      overviewFeatures(
        [card("f1", [worker("w1", { now: "reading" }), worker("w2", { now: "building" })])],
        new Map(),
      ),
    );
    expect(updated).not.toBe(first);
    expect(updated[0]!.rows[0]).toBe(first[0]!.rows[0]);
    expect(updated[0]!.rows[1]).not.toBe(first[0]!.rows[1]);
    expect(updated[0]!.rows[1]!.now).toBe("building");
  });
});
