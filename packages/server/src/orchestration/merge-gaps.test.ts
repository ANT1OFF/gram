import { describe, expect, it } from "@effect/vitest";
import {
  IDLE_HOLD_FLAG_MIN,
  serializeDigest,
  ThreadId,
  UNARMED_READY_FLAG_MIN,
  type MergeIntent,
  type PrStatus,
} from "@gram/contracts";
import { featuresOf, type WorkerFacts } from "./ledger.ts";
import { mergeIntentText } from "./merge-intent-text.ts";
import {
  mergeGapNotes,
  mergeGapsOf,
  nextMergeGapDue,
  trackUnarmedReady,
  unarmedReadyKeys,
} from "./merge-gaps.ts";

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
    expect(serializeDigest(digestOf(flagged), mergeIntentText)).toContain("neither armed nor held");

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

const followed = { repo: "acme/shop", number: 13, monitor: false };
const theirs = badge({
  number: 13,
  url: "https://github.com/acme/shop/pull/13",
  author: "someone",
  headRef: "their-branch",
});
const follower = (author: string) =>
  facts({
    thread: { ...facts().thread, extraPrs: [followed] },
    badge: badge({ author: "gram-bot" }),
    extraBadges: [{ ...theirs, author }],
  });
const claimer = {
  ...facts().thread,
  id: ThreadId.make("other"),
  boundPr: {
    ...followed,
    mergeWhenReady: {
      method: "squash",
      allowedBy: "autonomy",
      hold: "waits on a review",
      setAt: 0,
    },
  },
} as WorkerFacts["thread"];

describe("a PR the worker only follows", () => {
  it("is flagged when it is the worker's own, by who opened it", () => {
    expect(unarmedReadyKeys(follower("gram-bot"))).toContain("w acme/shop#13");
  });

  it("is not flagged when someone else opened it, from a branch not the worker's", () => {
    expect(unarmedReadyKeys(follower("someone"))).not.toContain("w acme/shop#13");
  });

  it("is not flagged while another thread holds it, which is that thread's decision", () => {
    expect(unarmedReadyKeys(follower("gram-bot"), [claimer])).not.toContain("w acme/shop#13");
  });
});

describe("a PR whose badge went stale", () => {
  it("does not count as ready, and starts its time over once fresh again", () => {
    const since = new Map<string, number>();
    const stale = facts({ badge: badge({ stale: { reason: "rate limited", since: 0 } }) });
    surveyed(since, facts(), 0);
    expect(rowOf(surveyed(since, stale, 10 * MIN)).pr?.unarmedReadyMin).toBeUndefined();
    expect(since.size).toBe(0);
    surveyed(since, facts(), 20 * MIN);
    expect(rowOf(surveyed(since, facts(), 30 * MIN)).pr?.unarmedReadyMin).toBeUndefined();
    const flagged = rowOf(surveyed(since, facts(), (20 + UNARMED_READY_FLAG_MIN) * MIN));
    expect(flagged.pr?.unarmedReadyMin).toBe(UNARMED_READY_FLAG_MIN);
  });
});

describe("a followed PR in a repo the worker has no checkout of", () => {
  const other = { repo: "acme/infra", number: 7, monitor: false };
  const worker = (intent?: MergeIntent, extraBadges: ReadonlyArray<PrStatus> = []) =>
    facts({
      thread: {
        ...facts().thread,
        extraPrs: [{ ...other, ...(intent === undefined ? {} : { mergeWhenReady: intent }) }],
      },
      extraBadges,
    });

  it("keeps its row, with the badge it has", () => {
    const infra = badge({ number: 7, url: "https://github.com/acme/infra/pull/7" });
    const row = rowOf(featuresOf([{ ...worker(undefined, [infra]), now: 0 }]));
    expect(row.morePrs).toEqual([expect.objectContaining({ repo: "acme/infra", number: 7 })]);
  });

  it("keeps its hold on the row while its badge is not known", () => {
    const row = rowOf(featuresOf([{ ...worker(held(0)), now: IDLE_HOLD_FLAG_MIN * MIN }]));
    expect(row.morePrs?.[0]).toMatchObject({
      repo: "acme/infra",
      number: 7,
      mergeWhenReady: { hold: "waits on independent review", heldBy: "orchestrator" },
    });
  });
});

describe("the threshold a merge gap is next due at", () => {
  it("is the earliest of a ready PR's and an agent hold's, after now", () => {
    const thread = facts({}, held(0)).thread;
    const since = new Map([["w acme/shop#13", 5 * MIN]]);
    expect(nextMergeGapDue([thread], since, 0)).toBe((5 + UNARMED_READY_FLAG_MIN) * MIN);
    expect(nextMergeGapDue([thread], since, 30 * MIN)).toBe(IDLE_HOLD_FLAG_MIN * MIN);
    expect(nextMergeGapDue([thread], since, IDLE_HOLD_FLAG_MIN * MIN)).toBeUndefined();
    expect(nextMergeGapDue([], since, 0)).toBeUndefined();
  });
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

describe("the notes on merge gaps", () => {
  const now = 10_000 * MIN;
  const flagged = featuresOf([{ ...facts({}, held(now - IDLE_HOLD_FLAG_MIN * MIN)), now }]);
  const withWorker = (edit: (worker: Worker) => Worker) =>
    flagged.map((feature) => ({ ...feature, workers: feature.workers.map(edit) }));

  it("leave out an archived worker's holds", () => {
    expect(mergeGapsOf(flagged)).toHaveLength(1);
    expect(mergeGapNotes(withWorker((worker) => ({ ...worker, state: "archived" })))).toEqual([]);
  });

  it("leave out a PR no longer open", () => {
    const merged = withWorker((worker) => ({ ...worker, pr: { ...worker.pr!, state: "merged" } }));
    expect(mergeGapNotes(merged)).toEqual([]);
  });

  it("are not raised for a parked worker's hold", () => {
    const parked = facts({}, held(now - IDLE_HOLD_FLAG_MIN * MIN));
    const row = rowOf(featuresOf([{ ...parked, thread: { ...parked.thread, parked: true }, now }]));
    expect(row.pr?.mergeWhenReady?.holdIdle).toBeUndefined();
  });
});

type Worker = ReturnType<typeof featuresOf>[number]["workers"][number];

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
