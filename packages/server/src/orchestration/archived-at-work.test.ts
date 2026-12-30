import { describe, expect, it } from "@effect/vitest";
import {
  featureState,
  type FeatureLedgerEntry,
  type ThreadId,
  type WorkerLedgerEntry,
} from "@gram/contracts";
import { filterWorkers, visibleFeatures } from "./ledger.ts";
import { storedSnapshot } from "./outbox.ts";
import { digestDiff, wakesWithoutDiff, wakeWorthy, type DigestSnapshot } from "./rules.ts";

const W = "w-archived" as ThreadId;

const archived = (over: Partial<WorkerLedgerEntry> = {}): WorkerLedgerEntry => ({
  feature: "mail",
  projectId: "p1" as WorkerLedgerEntry["projectId"],
  project: "shop",
  threadId: W,
  title: "Mail",
  state: "archived",
  status: "cold",
  pendingRequests: [],
  changedFiles: 0,
  overlapsWith: [],
  userIntervened: false,
  messagesFromOrchestrator: 0,
  ...over,
});
const featuresOf = (...workers: ReadonlyArray<WorkerLedgerEntry>): FeatureLedgerEntry[] => [
  { feature: "mail", state: featureState(workers.map((each) => each.state)), workers },
];
const asks = (...ids: ReadonlyArray<string>) => ({
  pendingRequests: ids.map((requestId) => ({
    kind: "question",
    ageMin: 0,
    requestId: requestId as never,
  })),
});
const AT_WORK = [
  ["running", archived({ status: "running" })],
  ["starting", archived({ status: "starting" })],
  ["asking", archived({ status: "needsInput", ...asks("q1") })],
] as const;

const shown = (worker: WorkerLedgerEntry, since?: number) =>
  visibleFeatures(featuresOf(worker), () => 0, { includeArchived: false, since }).flatMap(
    (feature) => feature.workers,
  );

describe("the workers shown without the archived ones", () => {
  it.each(AT_WORK)("keep an archived one that is %s, still as archived", (_name, worker) => {
    expect(shown(worker)).toEqual([worker]);
    expect(shown(worker, 10)).toEqual([worker]);
    expect(filterWorkers(featuresOf(worker), { live: true })).toHaveLength(1);
  });

  it("leave out an archived one at rest", () => {
    for (const status of ["idle", "cold", "error", "ended"] as const)
      expect(shown(archived({ status })), status).toEqual([]);
  });
});

/** What a digest at `worker` says, by an orchestrator whose stored snapshot is `before`. */
const digest = (worker: WorkerLedgerEntry, before: DigestSnapshot = {}) => {
  const diff = digestDiff({
    snapshot: before,
    ledger: { features: featuresOf(worker) },
    reports: [],
  });
  return {
    notes: diff.changes.map(({ from, to, note }) => [from, to, note]),
    wakes: diff.worthWaking,
    next: storedSnapshot(diff.nextSnapshot),
  };
};
describe("a digest on an archived worker at work", () => {
  const RUNS = "archived, but at work: its session runs";
  const ASKS = "archived, but at work: it waits on the user (question)";

  it("notes it once when it starts to run, and again only after it rested", () => {
    const rested = digest(archived());
    expect(rested).toMatchObject({ notes: [], wakes: false });
    const started = digest(archived({ status: "starting" }), rested.next);
    expect(started).toMatchObject({ notes: [["archived", "archived", RUNS]], wakes: true });
    const running = digest(archived({ status: "running" }), started.next);
    expect(running).toMatchObject({ notes: [], wakes: false });
    const over = digest(archived(), running.next);
    expect(over).toMatchObject({ notes: [], wakes: false });
    expect(digest(archived({ status: "running" }), over.next).notes).toHaveLength(1);
  });

  it("notes each request once, and not that it runs on once answered", () => {
    const running = digest(archived({ status: "running" }));
    const asked = digest(archived({ status: "needsInput", ...asks("q1") }), running.next);
    expect(asked).toMatchObject({ notes: [["archived", "archived", ASKS]], wakes: true });
    expect(digest(archived({ status: "needsInput", ...asks("q1") }), asked.next).notes).toEqual([]);
    expect(digest(archived({ status: "running" }), asked.next).notes).toEqual([]);
    expect(
      digest(archived({ status: "needsInput", ...asks("q1", "q2") }), asked.next).notes,
    ).toHaveLength(1);
  });
});

describe("an archived worker's wake", () => {
  it("goes out though the worker rests again before the digest is made", () => {
    const event = { type: "archivedAtWork", worker: "Mail", what: "runs" } as const;
    expect(wakeWorthy(event)).toBe('"Mail" is archived, but at work: its session runs');
    expect(wakesWithoutDiff(event)).toBe(true);
  });
});
