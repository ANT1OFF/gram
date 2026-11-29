import { describe, expect, it } from "@effect/vitest";
import { ThreadId, TurnId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ContinuationBudget,
  continuationBudgetAt,
  takeBootContinuation,
} from "./continuation-budget.ts";
import { bootRecords } from "./kept-sessions.ts";
import { MACHINE_RESTART_CONTINUATIONS, MACHINE_RESTART_WINDOW_MS } from "./machine-restart.ts";

const freshDir = () => mkdtempSync(join(tmpdir(), "continuations-"));

describe("the continuation budget", () => {
  it("is spent across Gram's restarts, and comes back once the window passes", () => {
    const file = join(freshDir(), "continuations.json");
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

  it.effect("is kept in the data folder of a Gram whose database is a file, headless or not", () =>
    Effect.gen(function* () {
      const dir = freshDir();
      const thread = ThreadId.make("thread-a");
      const spendOnce = Effect.gen(function* () {
        const budget = yield* ContinuationBudget;
        return budget.spend(thread, 1, 1_000);
      });
      const boot = (databaseFile: string) =>
        spendOnce.pipe(Effect.provide(Layer.fresh(bootRecords(dir, databaseFile))));

      // Each boot of a file-backed Gram reads what the one before spent.
      expect(yield* boot(join(dir, "gram.db"))).toBe(true);
      expect(yield* boot(join(dir, "gram.db"))).toBe(false);
      // An in-memory one has nothing to carry over: its threads don't outlive it.
      expect(yield* boot(":memory:")).toBe(true);
      expect(yield* boot(":memory:")).toBe(true);
    }),
  );

  it.effect("refuses the boot's continuation when its spend can't be saved", () =>
    Effect.gen(function* () {
      const notADir = join(freshDir(), "file");
      writeFileSync(notADir, "");
      const budget = continuationBudgetAt(join(notADir, "continuations.json"));
      const thread = ThreadId.make("thread-a");
      const runtimes = {
        cutAtBoot: [
          {
            id: TurnId.make("turn-a"),
            threadId: thread,
            startedAt: 0,
            endedAt: 1,
            reason: "interrupted" as const,
          },
        ],
        continuationBudget: budget,
      };
      expect(budget.spendDurably(thread, MACHINE_RESTART_CONTINUATIONS, 0)).toBe("unsaved");
      expect(yield* takeBootContinuation(runtimes, thread)).toBe(false);
      // A budget that saves grants it.
      const saving = { ...runtimes, continuationBudget: ContinuationBudget.inMemory() };
      expect(yield* takeBootContinuation(saving, thread)).toBe(true);
    }),
  );
});
