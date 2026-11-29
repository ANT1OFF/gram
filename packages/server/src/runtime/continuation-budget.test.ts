import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { continuationBudgetAt } from "./continuation-budget.ts";
import { MACHINE_RESTART_CONTINUATIONS, MACHINE_RESTART_WINDOW_MS } from "./machine-restart.ts";

describe("the continuation budget", () => {
  it("is spent across Gram's restarts, and comes back once the window passes", () => {
    const file = join(mkdtempSync(join(tmpdir(), "continuations-")), "continuations.json");
    const thread = ThreadId.make("thread-a");
    const now = 10 * MACHINE_RESTART_WINDOW_MS;

    const before = continuationBudgetAt(file);
    for (let i = 0; i < MACHINE_RESTART_CONTINUATIONS; i++)
      expect(before.spend(thread, MACHINE_RESTART_CONTINUATIONS, now + i)).toBe(true);

    // A Gram started after that one reads what it spent.
    const after = continuationBudgetAt(file);
    expect(after.spend(thread, MACHINE_RESTART_CONTINUATIONS, now + 10)).toBe(false);
    expect(after.spend(ThreadId.make("thread-b"), MACHINE_RESTART_CONTINUATIONS, now)).toBe(true);
    expect(
      after.spend(thread, MACHINE_RESTART_CONTINUATIONS, now + MACHINE_RESTART_WINDOW_MS + 5),
    ).toBe(true);
  });
});
