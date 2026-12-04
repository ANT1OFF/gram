import { describe, expect, it } from "@effect/vitest";
import { HostId, type ThreadStatus } from "@gram/contracts";
import { makeMachineTurns } from "./machine-turns.ts";

const SINCE = 1_800_000_000_000;
const MACHINE = HostId.make("m-worker");
const OTHER = HostId.make("m-other");

const thread = (id: string, hostId: HostId) => ({
  checkout: { kind: "worktree" as const, path: `/work/${id}`, hostId },
});

const summary = (
  of: ReturnType<typeof thread>,
  status: ThreadStatus,
  more: {
    readonly queue?: ReadonlyArray<unknown>;
    readonly background?: ReadonlyArray<unknown>;
  } = {},
) => ({ thread: of, status, queue: [], ...more });

describe("a worker machine's turns, as its provider is told them", () => {
  it("runs from a turn's start to its end, and is idle since that end", () => {
    const turns = makeMachineTurns(SINCE);
    const worker = thread("t-1", MACHINE);
    // Nothing has run since this Gram began to watch: idle since then, never longer.
    expect(turns.of(MACHINE, [summary(worker, "idle")], SINCE + 60_000)).toEqual({
      running: false,
      idleSince: SINCE,
    });
    expect(turns.of(MACHINE, [summary(worker, "running")], SINCE + 120_000)).toEqual({
      running: true,
    });
    // Waiting on a question is still the turn.
    expect(turns.of(MACHINE, [summary(worker, "needsInput")], SINCE + 150_000)).toEqual({
      running: true,
    });
    turns.ended(worker, SINCE + 170_000);
    expect(turns.of(MACHINE, [summary(worker, "idle")], SINCE + 180_000)).toEqual({
      running: false,
      idleSince: SINCE + 170_000,
    });
  });

  it("counts a turn seen at a look even when its end went unnoted", () => {
    const turns = makeMachineTurns(SINCE);
    const worker = thread("t-1", MACHINE);
    turns.of(MACHINE, [summary(worker, "running")], SINCE + 120_000);
    expect(turns.of(MACHINE, [summary(worker, "error")], SINCE + 180_000)).toEqual({
      running: false,
      idleSince: SINCE + 120_000,
    });
  });

  it("is busy while any worker on the machine is, and not for one on another machine", () => {
    const turns = makeMachineTurns(SINCE);
    const resting = summary(thread("t-1", MACHINE), "idle");
    const elsewhere = summary(thread("t-2", OTHER), "running");
    expect(turns.of(MACHINE, [resting, elsewhere], SINCE)).toMatchObject({ running: false });
    for (const busy of [
      summary(thread("t-3", MACHINE), "running"),
      summary(thread("t-3", MACHINE), "idle", { queue: [{}] }),
      summary(thread("t-3", MACHINE), "idle", { background: [{}] }),
    ])
      expect(turns.of(MACHINE, [resting, busy, elsewhere], SINCE)).toEqual({ running: true });
  });
});
