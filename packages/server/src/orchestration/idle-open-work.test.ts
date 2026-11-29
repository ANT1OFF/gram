import { describe, expect, it } from "@effect/vitest";
import type { ThreadId, WorkerLedgerEntry } from "@gram/contracts";
import {
  IDLE_OPEN_WORK_MS,
  IDLE_OPEN_WORK_REPEAT_MS,
  idleWithOpenWork,
  type IdleWorkerFacts,
} from "./idle-open-work.ts";

// The stuck-worker watchdog: who it names, what keeps it silent, and how often it repeats.

const MIN = 60_000;
const NOW = 1_000 * MIN;

const worker = (overrides: Partial<WorkerLedgerEntry> = {}): IdleWorkerFacts["worker"] => ({
  state: "working",
  status: "idle",
  pendingRequests: [],
  userIntervened: false,
  ...overrides,
});

const facts = (overrides: Partial<IdleWorkerFacts> = {}): IdleWorkerFacts => ({
  worker: worker(),
  parked: false,
  paused: false,
  lastTurn: { id: "turn-1", startedAt: NOW - 30 * MIN, endedAt: NOW - 25 * MIN },
  lastActivityAt: NOW - 25 * MIN,
  openWaits: 0,
  openQuestions: 0,
  background: 0,
  now: NOW,
  ...overrides,
});

const report = (state: "done" | "progress" | "blocked", at = NOW - 26 * MIN) => ({
  threadId: "thread-w1" as ThreadId,
  state,
  summary: "s",
  at,
});

describe("idle with open work", () => {
  it("names a worker at rest past the threshold with open work and nothing to wake it", () => {
    expect(idleWithOpenWork(facts())).toEqual({ why: "it hasn't reported", idleMin: 25 });
    expect(
      idleWithOpenWork(facts({ worker: worker({ lastReport: report("progress") }) }))?.why,
    ).toBe("its last report is progress");
    // A merged worker with plan steps left, or a cut last turn, has open work despite `done`.
    expect(
      idleWithOpenWork(
        facts({
          worker: worker({ state: "merged", lastReport: report("done"), openWork: "planLeft" }),
        }),
      )?.why,
    ).toBe("plan steps left after its merge");
    expect(
      idleWithOpenWork(
        facts({
          worker: worker({ status: "cold", lastReport: report("done"), openWork: "turnCut" }),
        }),
      )?.why,
    ).toBe("its last turn was cut short");
  });

  it("stays silent for a worker with no open work or not yet idle long enough", () => {
    expect(
      idleWithOpenWork(facts({ worker: worker({ state: "merged", lastReport: report("done") }) })),
    ).toBeUndefined();
    const recent = NOW - IDLE_OPEN_WORK_MS + MIN;
    expect(idleWithOpenWork(facts({ lastActivityAt: recent }))).toBeUndefined();
    expect(idleWithOpenWork(facts({ lastInputAt: recent }))).toBeUndefined();
    expect(
      idleWithOpenWork(facts({ worker: worker({ lastReport: report("progress", recent) }) })),
    ).toBeUndefined();
    expect(idleWithOpenWork(facts({ worker: worker({ status: "running" }) }))).toBeUndefined();
  });

  it.each<[string, Partial<IdleWorkerFacts>]>([
    ["a wake", { worker: worker({ wakes: [{ id: "w", at: NOW + MIN, note: "n" }] }) }],
    ["a monitor", { worker: worker({ waitingOnAutomation: true }) }],
    ["a run watch", { worker: worker({ runWatches: [{ repo: "acme/app", runId: 1, since: 1 }] }) }],
    ["a Waiting-on-you card", { openWaits: 1 }],
    [
      "an approval card",
      { worker: worker({ pendingRequests: [{ kind: "approval", ageMin: 30 }] }) },
    ],
    ["an open question", { openQuestions: 1 }],
    [
      "a usage-limit hold",
      { worker: worker({ limitWait: { kind: "limit", resumeAt: NOW + MIN } as never }) },
    ],
    ["background work", { background: 1 }],
    ["archiving", { parked: true }],
    ["an archived state", { worker: worker({ state: "archived" }) }],
    ["a pause", { paused: true }],
    ["the user talking to it", { worker: worker({ userIntervened: true }) }],
    ["a stop the user asked", { stoppedTurn: "turn-1" }],
  ])("is silenced by %s", (_, overrides) => {
    expect(idleWithOpenWork(facts(overrides))).toBeUndefined();
  });

  it("repeats at most hourly", () => {
    expect(
      idleWithOpenWork(facts({ toldAt: NOW - IDLE_OPEN_WORK_REPEAT_MS + MIN })),
    ).toBeUndefined();
    expect(idleWithOpenWork(facts({ toldAt: NOW - IDLE_OPEN_WORK_REPEAT_MS }))?.idleMin).toBe(25);
  });
});
