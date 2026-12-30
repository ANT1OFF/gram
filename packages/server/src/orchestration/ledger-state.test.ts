import { describe, expect, it } from "@effect/vitest";
import { TurnId } from "@gram/contracts";
import { featuresOf, isLiveWorker, type WorkerFacts } from "./ledger.ts";

// A worker's state while some of what decides it is still to be looked up.

const merged = {
  number: 204,
  url: "https://github.com/acme/shop/pull/204",
};

const facts = (over: Partial<WorkerFacts>, thread: object = {}): WorkerFacts => ({
  thread: {
    id: "w",
    projectId: "p1",
    title: "w",
    model: { agent: "claude", model: "claude-sonnet-5-5" },
    parked: false,
    createdAt: 1,
    checkout: { path: "/tmp/w" },
    spawnedBy: { threadId: "orch", feature: "resume" },
    boundPr: { repo: "acme/shop", number: 204, monitor: false },
    completedAt: 5,
    completedReason: "prMerged",
    settledMerge: { merged: [merged] },
    ...thread,
  } as unknown as WorkerFacts["thread"],
  project: undefined,
  status: "idle",
  usage: undefined,
  pendingRequests: [],
  completedReason: "prMerged",
  git: { repo: true, changedFiles: 0, origin: "acme/shop" } as NonNullable<WorkerFacts["git"]>,
  badge: undefined,
  files: [],
  lastReport: undefined,
  memo: { started: true } as WorkerFacts["memo"],
  extras: [],
  extraBadges: [],
  ...over,
});

const row = (worker: WorkerFacts) => featuresOf([worker])[0]!.workers[0]!;

describe("a merged worker whose PR badge isn't looked up yet", () => {
  it("stays merged rather than reading as in review with no PR", () => {
    const waiting = row(facts({}));
    expect(waiting.state).toBe("merged");
    expect(waiting.pr).toBeUndefined();
  });

  it("is in review only for a PR its merge doesn't account for", () => {
    // Bound to a later PR, not yet looked up: that one may well be open.
    const rebound = facts({}, { boundPr: { repo: "acme/shop", number: 230, monitor: false } });
    expect(row(rebound).state).toBe("inReview");
    // Not completed on a merge: nothing says it merged.
    expect(row(facts({ completedReason: undefined }, { completedReason: undefined })).state).toBe(
      "inReview",
    );
  });
});

const live = (over: Partial<WorkerFacts>) => {
  const archived = row(facts(over, { parked: true }));
  expect(archived.state).toBe("archived");
  return isLiveWorker(archived);
};

describe("an archived worker", () => {
  it("holds its place and its machine while its session works or asks, and not at rest", () => {
    expect(live({ status: "running" })).toBe(true);
    expect(live({ status: "starting" })).toBe(true);
    expect(live({ pendingRequests: [{ kind: "approval", ageMin: 0 }] })).toBe(true);
    for (const status of ["idle", "cold", "error"] as const) expect(live({ status })).toBe(false);
  });
});

const step = (status: "todo" | "done") => ({
  id: `s-${status}`,
  text: status,
  status,
  source: "agent",
});

const planned = (...statuses: ReadonlyArray<"todo" | "done">) =>
  ({
    plan: { goal: "g", steps: statuses.map(step), basis: "", updatedAt: 1, updatedBy: "agent" },
    turnPlan: undefined,
  }) as unknown as WorkerFacts["plan"];

describe("a merged worker with work left", () => {
  const done = { threadId: "w", state: "done", summary: "s", at: 10 } as WorkerFacts["lastReport"];

  it("has open work while its plan has steps left, and is finished once they are done", () => {
    const left = row(facts({ plan: planned("done", "todo"), lastReport: done }));
    expect(left.state).toBe("merged");
    expect(left.openWork).toBe("planLeft");
    expect(isLiveWorker(left)).toBe(true);
    const finished = row(facts({ plan: planned("done", "done"), lastReport: done }));
    expect(finished.openWork).toBeUndefined();
    expect(isLiveWorker(finished)).toBe(false);
  });

  it("has open work when its last turn was cut after its report, unless a stop was asked", () => {
    const cut = {
      id: TurnId.make("t2"),
      startedAt: 20,
      endedAt: 30,
      reason: "interrupted" as const,
    };
    expect(row(facts({ lastReport: done, lastTurn: cut })).openWork).toBe("turnCut");
    const asked = { started: true, stoppedTurn: "t2" } as WorkerFacts["memo"];
    expect(row(facts({ lastReport: done, lastTurn: cut, memo: asked })).openWork).toBeUndefined();
    const reportedAfter = { ...done!, at: 40 };
    expect(row(facts({ lastReport: reportedAfter, lastTurn: cut })).openWork).toBeUndefined();
    expect(
      row(facts({ lastReport: done, lastTurn: { ...cut, reason: "completed" } })).openWork,
    ).toBeUndefined();
  });
});
