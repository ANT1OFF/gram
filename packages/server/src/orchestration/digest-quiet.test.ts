import { describe, expect, it } from "@effect/vitest";
import {
  featureState,
  type FeatureLedgerEntry,
  type ThreadId,
  type WorkerLedgerEntry,
} from "@gram/contracts";
import { digestDiff, unchangedWorkers, userStillAway, wakeWorthy } from "./rules.ts";

// What a digest stays quiet about: a worker re-arming its own waits, old news, and rows read before.

const W1 = "thread-w1" as ThreadId;
const W2 = "thread-w2" as ThreadId;
const W3 = "thread-w3" as ThreadId;

const ledgerWorker = (overrides: Partial<WorkerLedgerEntry> = {}): WorkerLedgerEntry => ({
  feature: "mail-trigger",
  projectId: "project-1" as WorkerLedgerEntry["projectId"],
  project: "example-agent-factory",
  threadId: W1,
  title: "Mail trigger: control plane",
  state: "working",
  status: "running",
  pendingRequests: [],
  changedFiles: 0,
  overlapsWith: [],
  userIntervened: false,
  messagesFromOrchestrator: 0,
  ...overrides,
});

const conflicting = (pr: Partial<NonNullable<WorkerLedgerEntry["pr"]>>, more = {}) =>
  ledgerWorker({
    state: "inReview",
    status: "idle",
    pr: { repo: "example/app", number: 2, state: "open", checks: "passing", ...pr },
    ...more,
  });

const ledgerOf = (
  ...workers: ReadonlyArray<WorkerLedgerEntry>
): { readonly features: ReadonlyArray<FeatureLedgerEntry> } => {
  const names = [...new Set(workers.map((each) => each.feature))];
  return {
    features: names.map((feature) => {
      const own = workers.filter((each) => each.feature === feature);
      return { feature, state: featureState(own.map((each) => each.state)), workers: own };
    }),
  };
};

const acknowledged = (...workers: ReadonlyArray<WorkerLedgerEntry>) =>
  digestDiff({ snapshot: {}, ledger: ledgerOf(...workers), reports: [] }).nextSnapshot;

const digest = (
  before: ReadonlyArray<WorkerLedgerEntry>,
  after: ReadonlyArray<WorkerLedgerEntry>,
) => digestDiff({ snapshot: acknowledged(...before), ledger: ledgerOf(...after), reports: [] });

const rearming = (minute: number, runId?: number) =>
  ledgerWorker({
    state: "working",
    status: "idle",
    waitingOnAutomation: true,
    wakes: [{ id: `w${minute}`, at: minute * 60_000, note: "append a line" }],
    ...(runId === undefined ? {} : { runWatches: [{ repo: "example/app", runId, since: 1 }] }),
  });

const diffOf = (resting: WorkerLedgerEntry, state: "progress" | "done") =>
  digestDiff({
    snapshot: acknowledged(resting),
    ledger: ledgerOf(resting),
    reports: [{ threadId: W1, state }],
  });

describe("digest quiet", () => {
  it("names the pull request a wake is about, and calls a new number opened, not reopened", () => {
    const moved = wakeWorthy({
      type: "pr",
      worker: "Board",
      previous: { number: 76, state: "merged", checks: "passing" },
      current: { number: 77, state: "open", checks: "pending" },
    });
    expect(moved).toContain("#77");
    expect(moved).not.toContain("reopened");
    const same = wakeWorthy({
      type: "pr",
      worker: "Board",
      previous: { number: 77, state: "closed", checks: "passing" },
      current: { number: 77, state: "open", checks: "pending" },
    });
    expect(same).toContain("reopened");
  });

  it("folds live workers with no change, report or question since the last digest", () => {
    const steady = ledgerWorker({ state: "inReview" });
    const moved = ledgerWorker({ threadId: W2, state: "working" });
    const asked = ledgerWorker({ threadId: W3, state: "question" });
    const features = ledgerOf(steady, moved, asked).features;
    const input = {
      features,
      changes: [{ threadId: W2 }],
      reports: [],
      asked: [W3],
      quiet: [],
    };
    expect(unchangedWorkers({ ...input, variant: "digest" })).toEqual([W1]);
    expect(unchangedWorkers({ ...input, variant: "boot" })).toEqual([]);
    expect(unchangedWorkers({ ...input, variant: "away", reports: [{ threadId: W1 }] })).toEqual(
      [],
    );
  });

  it("says the user is still away only when they already were at the last digest", () => {
    const now = 10 * 3_600_000;
    const min = 60_000;
    // Away 64 min; the last digest went 10 min ago, when they had been away 54 min.
    expect(userStillAway(64, now - 10 * min, now, "digest")).toBe(true);
    // Away 35 min; the last digest went 10 min ago, at 25 min, before they counted as away.
    expect(userStillAway(35, now - 10 * min, now, "digest")).toBe(false);
    expect(userStillAway(64, now - 10 * min, now, "boot")).toBe(false);
    expect(userStillAway(undefined, now - 10 * min, now, "digest")).toBe(false);
  });

  it("says nothing when a worker only re-arms its own wakes and monitors", () => {
    const at = rearming;
    let snapshot = acknowledged(at(3));
    for (const [minute, runId] of [[6], [9, 41], [12, 42], [15]] as const) {
      const diff = digestDiff({
        snapshot,
        ledger: ledgerOf(at(minute, runId)),
        reports: [],
        turnEnds: { [W1]: minute },
      });
      expect(diff.changes).toEqual([]);
      expect(diff.worthWaking).toBe(false);
      snapshot = diff.nextSnapshot;
    }
    // The same worker's merged release, though, is news.
    const released = {
      ...at(15),
      state: "merged" as const,
      pr: { repo: "example/app", number: 9, state: "merged" as const },
    };
    expect(
      digestDiff({ snapshot, ledger: ledgerOf(released), reports: [], turnEnds: { [W1]: 15 } })
        .worthWaking,
    ).toBe(true);
  });

  it("leaves a lone worker's move to review to its own change row", () => {
    const diff = digest(
      [ledgerWorker({ state: "working" })],
      [ledgerWorker({ state: "inReview" })],
    );
    expect(diff.changes).toHaveLength(1);
    expect(diff.notes).toEqual([]);
  });

  it("holds progress from a worker at work, but not from one that rests with nothing armed", () => {
    expect(diffOf(ledgerWorker(), "progress")).toMatchObject({ worthWaking: false, later: true });
    // So does a pull request opening.
    const opened = digest([ledgerWorker()], [ledgerWorker({ state: "inReview" })]);
    expect(opened).toMatchObject({ worthWaking: false, later: true });
    expect(diffOf(ledgerWorker(), "done").worthWaking).toBe(true);
    expect(diffOf(ledgerWorker({ status: "idle" }), "progress").worthWaking).toBe(true);
    const armed = ledgerWorker({ status: "idle", wakes: [{ id: "w", at: 9, note: "later" }] });
    expect(diffOf(armed, "progress").worthWaking).toBe(false);
  });

  it("holds failing checks for the worker to fix, wakes on them when asked, and drops passing ones", () => {
    const base = ledgerWorker({
      state: "inReview",
      status: "idle",
      pr: { repo: "example/app", number: 2, state: "open", checks: "pending", mergeState: "CLEAN" },
    });
    const red = { ...base, pr: { ...base.pr!, checks: "failing" } };
    expect(digest([base], [red])).toMatchObject({ worthWaking: false, later: true });
    expect(
      digestDiff({
        snapshot: acknowledged(base),
        ledger: ledgerOf(red),
        reports: [],
        wakeAlso: ["checks"],
      }).worthWaking,
    ).toBe(true);
    const green = { ...base, pr: { ...base.pr!, checks: "passing" } };
    expect(digest([base], [green])).toMatchObject({
      changes: [],
      worthWaking: false,
      later: false,
    });
  });

  it("tells of a conflict once, however often the worker's facts move around it", () => {
    const step = (
      snapshot: ReturnType<typeof acknowledged>,
      worker: ReturnType<typeof ledgerWorker>,
    ) => digestDiff({ snapshot, ledger: ledgerOf(worker), reports: [] });

    const conflicted = step(
      acknowledged(conflicting({ mergeState: "CLEAN" })),
      conflicting({ mergeState: "DIRTY" }),
    );
    expect(conflicted.worthWaking).toBe(true);
    // The base moves, so GitHub works it out again: unknown for a while, then the same conflict.
    const unknown = step(conflicted.nextSnapshot, conflicting({ mergeState: "UNKNOWN" }));
    expect(unknown.worthWaking).toBe(false);
    const again = step(
      unknown.nextSnapshot,
      conflicting({ checks: "pending", mergeState: "DIRTY" }),
    );
    expect(again.worthWaking).toBe(false);
    // A request beside it is news, and so is a conflict that comes back once it was solved.
    const asks = conflicting(
      { mergeState: "DIRTY" },
      { pendingRequests: [{ kind: "approval", requestId: "r1", summary: "Run it" }] },
    );
    expect(step(again.nextSnapshot, asks).worthWaking).toBe(true);
    const solved = step(again.nextSnapshot, conflicting({ mergeState: "CLEAN" }));
    expect(step(solved.nextSnapshot, conflicting({ mergeState: "DIRTY" })).worthWaking).toBe(true);
  });
});
