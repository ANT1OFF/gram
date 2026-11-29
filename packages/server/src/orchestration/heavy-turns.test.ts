import type { ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import {
  askTurn,
  dueTurns,
  gaveBack,
  granted,
  KILL_WINDOW_MS,
  live,
  memoryKilled,
  NO_TURNS,
  SAME_STEP_MS,
  slotsOf,
  type MachineTurns,
} from "./heavy-turns.ts";

const A = "thread-a" as ThreadId;
const B = "thread-b" as ThreadId;
const C = "thread-c" as ThreadId;
const MIN = 60_000;

const ask = (thread: ThreadId, at = 0, size = "large") => ({ thread, size, at });
const hold = (thread: ThreadId, until: number, size = "large") => ({ thread, size, until });

/** Admits `threads` in turn as the machine answers each with a hold until `until`. */
const holding = (threads: ReadonlyArray<ThreadId>, until = 30 * MIN): MachineTurns =>
  threads.reduce((turns, thread) => granted(turns, hold(thread, until), 0), NO_TURNS);

describe("turns for heavy steps on a shared machine", () => {
  it("runs two at once and puts a third in line behind them", () => {
    const two = holding([A, B]);
    const { turns, verdict } = askTurn(two, ask(C), 0);
    expect(verdict).toMatchObject({ kind: "queued", position: 1 });
    expect(dueTurns(turns, 0)).toEqual([]);
    // A gives its room back: C is next, and gets the slot.
    expect(dueTurns(gaveBack(turns, A, MIN), MIN).map((each) => each.thread)).toEqual([C]);
  });

  it("frees a slot when a hold runs out without being given back", () => {
    const { turns } = askTurn(holding([A, B], 10 * MIN), ask(C), 0);
    expect(dueTurns(turns, 10 * MIN - 1)).toEqual([]);
    expect(dueTurns(turns, 10 * MIN).map((each) => each.thread)).toEqual([C]);
  });

  it("keeps the line in order: a later ask doesn't jump one that waits", () => {
    const D = "thread-d" as ThreadId;
    const waiting = askTurn(holding([A, B]), ask(C, 1), 1).turns;
    const freed = gaveBack(waiting, A, 2);
    // A slot is free, but C asked first: D waits behind it, and asking again keeps C's place.
    expect(askTurn(freed, ask(D, 3), 3).verdict).toMatchObject({ kind: "queued", position: 2 });
    expect(askTurn(freed, ask(C, 4), 4).verdict).toEqual({ kind: "admit" });
  });

  it("admits a worker that already holds room again, to extend it", () => {
    expect(askTurn(holding([A, B]), ask(A), 0).verdict).toEqual({ kind: "admit" });
  });

  it("runs four at once while the machine holds the larger size", () => {
    const larger = granted(holding([A]), hold(B, 30 * MIN, "xlarge"), 0);
    expect(slotsOf(larger, 0)).toBe(4);
    expect(askTurn(larger, ask(C), 0).verdict).toEqual({ kind: "admit" });
  });

  it("runs one at a time for an hour after a memory kill", () => {
    const { turns } = memoryKilled(holding([A, B]), 0);
    expect(slotsOf(turns, 0)).toBe(1);
    const freed = gaveBack(gaveBack(turns, A, MIN), B, MIN);
    const first = askTurn(freed, ask(A, MIN), MIN);
    const running = granted(first.turns, hold(A, 40 * MIN), MIN);
    expect(askTurn(running, ask(B, MIN), MIN).verdict).toMatchObject({ kind: "queued" });
    expect(slotsOf(running, KILL_WINDOW_MS)).toBe(2);
  });
});

describe("a step killed for memory while it ran alone", () => {
  it("escalates only the second time within the hour", () => {
    const first = memoryKilled(holding([A]), 0);
    expect(first.escalate).toBeUndefined();
    const again = memoryKilled(granted(first.turns, hold(A, 50 * MIN), 10 * MIN), 20 * MIN);
    expect(again.escalate).toBe(A);
  });

  it("takes kills within two minutes of each other as the same failed step", () => {
    const first = memoryKilled(holding([A]), 0);
    const sameStep = memoryKilled(first.turns, SAME_STEP_MS - 1);
    expect(sameStep.escalate).toBeUndefined();
    expect(memoryKilled(sameStep.turns, SAME_STEP_MS).escalate).toBe(A);
  });

  it("doesn't escalate when two steps ran: that is a matter of turns", () => {
    const first = memoryKilled(holding([A, B]), 0);
    expect(memoryKilled(first.turns, 10 * MIN).escalate).toBeUndefined();
  });

  it("counts the machine's kills within the hour, for worker_machines", () => {
    const twice = memoryKilled(memoryKilled(NO_TURNS, 0).turns, 10 * MIN).turns;
    expect(live(twice, 20 * MIN).kills).toEqual([0, 10 * MIN]);
    expect(live(twice, KILL_WINDOW_MS + 1).kills).toEqual([10 * MIN]);
  });

  it("forgets a kill older than the hour", () => {
    const first = memoryKilled(holding([A], 3 * KILL_WINDOW_MS), 0);
    expect(memoryKilled(first.turns, KILL_WINDOW_MS + 1).escalate).toBeUndefined();
  });

  it("doesn't escalate a step that already holds the larger size", () => {
    const larger = granted(NO_TURNS, hold(A, 60 * MIN, "xlarge"), 0);
    const first = memoryKilled(larger, 0);
    expect(memoryKilled(first.turns, 10 * MIN).escalate).toBeUndefined();
  });
});
