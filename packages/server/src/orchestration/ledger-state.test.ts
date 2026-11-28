import { describe, expect, it } from "@effect/vitest";
import { featuresOf, type WorkerFacts } from "./ledger.ts";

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
