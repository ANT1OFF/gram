import { describe, expect, it } from "@effect/vitest";
import {
  IDLE_HOLD_FLAG_MIN,
  serializeDigest,
  UNARMED_READY_FLAG_MIN,
  type MergeIntent,
  type PrStatus,
} from "@gram/contracts";
import { featuresOf, type WorkerFacts } from "./ledger.ts";
import { mergeGapNotes, trackUnarmedReady, unarmedReadyKeys } from "./merge-gaps.ts";

// A worker's PR that is green and mergeable with nothing set to merge or hold it is flagged once it
// has sat so a while, and a hold waiting on an agent with nothing set to end it likewise.

const MIN = 60_000;

const badge = (over: Partial<PrStatus> = {}): PrStatus => ({
  number: 12,
  state: "OPEN",
  url: "https://github.com/acme/shop/pull/12",
  title: "t",
  isDraft: false,
  checks: "passing",
  headMatches: true,
  aheadOfPr: false,
  headRefOid: "h1",
  mergeState: "CLEAN",
  ...over,
});

const facts = (over: Partial<WorkerFacts> = {}, intent?: MergeIntent): WorkerFacts => ({
  thread: {
    id: "w",
    projectId: "p1",
    title: "w",
    model: { agent: "claude", model: "claude-sonnet-5-5" },
    parked: false,
    createdAt: 1,
    checkout: { path: "/tmp/w" },
    spawnedBy: { threadId: "orch", feature: "gaps" },
    boundPr: {
      repo: "acme/shop",
      number: 12,
      monitor: false,
      ...(intent === undefined ? {} : { mergeWhenReady: intent }),
    },
  } as unknown as WorkerFacts["thread"],
  project: undefined,
  status: "idle",
  usage: undefined,
  pendingRequests: [],
  completedReason: undefined,
  git: { repo: true, changedFiles: 0, origin: "acme/shop" } as NonNullable<WorkerFacts["git"]>,
  badge: badge(),
  files: [],
  lastReport: undefined,
  memo: { started: true } as WorkerFacts["memo"],
  extras: [],
  extraBadges: [],
  ...over,
});

/** The survey's step: track readiness at `now`, then build the worker's row. */
const surveyed = (since: Map<string, number>, worker: WorkerFacts, now: number) => {
  trackUnarmedReady(since, new Set(unarmedReadyKeys(worker)), now, () => true);
  return featuresOf([{ ...worker, now, readySince: since }]);
};

const rowOf = (features: ReturnType<typeof featuresOf>) => features[0]!.workers[0]!;

describe("a worker's PR ready to merge with nothing set to merge or hold it", () => {
  it("is flagged once it has sat a while, and clears when it is armed", () => {
    const since = new Map<string, number>();
    const start = 1_000 * MIN;
    expect(rowOf(surveyed(since, facts(), start)).pr?.unarmedReadyMin).toBeUndefined();
    const later = start + UNARMED_READY_FLAG_MIN * MIN;
    const flagged = surveyed(since, facts(), later);
    expect(rowOf(flagged).pr?.unarmedReadyMin).toBe(UNARMED_READY_FLAG_MIN);
    expect(mergeGapNotes(flagged)).toHaveLength(1);
    expect(serializeDigest(digestOf(flagged))).toContain("neither armed nor held");

    const armed = surveyed(
      since,
      facts({}, { method: "squash", allowedBy: "autonomy", setAt: later }),
      later + MIN,
    );
    expect(rowOf(armed).pr?.unarmedReadyMin).toBeUndefined();
    expect(mergeGapNotes(armed)).toEqual([]);
    expect(since.size).toBe(0);
  });

  it.each([
    ["a draft", { isDraft: true }],
    ["failing checks", { checks: "failing" as const }],
    ["a conflict", { mergeState: "DIRTY" }],
    ["a merged PR", { state: "MERGED" as const }],
  ])("is not flagged with %s", (_, over) => {
    const since = new Map<string, number>();
    surveyed(since, facts({ badge: badge(over) }), 0);
    const row = rowOf(surveyed(since, facts({ badge: badge(over) }), 60 * MIN));
    expect(row.pr?.unarmedReadyMin).toBeUndefined();
  });

  it("is not flagged while held, which is a decision", () => {
    const held: MergeIntent = {
      method: "squash",
      allowedBy: "autonomy",
      hold: "waits on independent review",
      heldBy: "orchestrator",
      setAt: 0,
    };
    const since = new Map<string, number>();
    surveyed(since, facts({}, held), 0);
    const row = rowOf(surveyed(since, facts({}, held), 60 * MIN)).pr!;
    expect(row.unarmedReadyMin).toBeUndefined();
    expect(row.mergeWhenReady).toMatchObject({ hold: "waits on independent review", heldMin: 60 });
  });
});

const held = (heldAt: number): MergeIntent => ({
  method: "squash",
  allowedBy: "autonomy",
  hold: "waits on independent review",
  holdWaitsOn: "agent",
  heldBy: "orchestrator",
  heldAt,
  setAt: heldAt,
});

describe("a hold waiting on an agent", () => {
  const now = 10_000 * MIN;
  const at = (worker: WorkerFacts) => rowOf(featuresOf([{ ...worker, now }]));

  it("is flagged once it has stood long with nothing set to end it", () => {
    const old = at(facts({}, held(now - IDLE_HOLD_FLAG_MIN * MIN)));
    expect(old.pr?.mergeWhenReady).toMatchObject({ holdIdle: true });
    expect(
      mergeGapNotes(featuresOf([{ ...facts({}, held(now - IDLE_HOLD_FLAG_MIN * MIN)), now }])),
    ).toHaveLength(1);
  });

  it("is not flagged while young, while its worker works, or with a wake set", () => {
    expect(at(facts({}, held(now - MIN))).pr?.mergeWhenReady?.holdIdle).toBeUndefined();
    const old = held(now - IDLE_HOLD_FLAG_MIN * MIN);
    expect(at(facts({ status: "running" }, old)).pr?.mergeWhenReady?.holdIdle).toBeUndefined();
    const wake = { id: "k", at: now + MIN, note: "check the review" };
    expect(at(facts({ wakes: [wake] }, old)).pr?.mergeWhenReady?.holdIdle).toBeUndefined();
  });
});

const digestOf = (features: ReturnType<typeof featuresOf>) => ({
  kind: "orchestration" as const,
  variant: "digest" as const,
  generation: 1,
  workspaceId: "ws" as never,
  workspaceName: "ws",
  reasons: [],
  changes: [],
  reports: [],
  features,
  budget: { maxConcurrentWorkers: 4, liveWorkers: 1 } as never,
  notes: [],
});
