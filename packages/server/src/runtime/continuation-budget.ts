import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import {
  continuationHold,
  MACHINE_RESTART_CONTINUATIONS,
  recentContinuations,
} from "./machine-restart.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";

/**
 * When each thread's work was last carried on by Gram itself, after a machine restart, a killed CLI
 * or Gram's own restart: one budget for all of them (`MACHINE_RESTART_CONTINUATIONS` an hour), so
 * a thread that keeps getting cut waits for the user however it is cut.
 */
export interface ContinuationBudgetShape {
  /** The thread's continuations within the window before `now`. */
  readonly recent: (threadId: ThreadId, now: number) => ReadonlyArray<number>;
  /** Keeps `recent` as the thread's continuations. */
  readonly keep: (threadId: ThreadId, recent: ReadonlyArray<number>) => void;
  /** Spends one at `now` when fewer than `maximum` are within the window; answers whether it did. */
  readonly spend: (threadId: ThreadId, maximum: number, now: number) => boolean;
}

const budgetOver = (
  times: Map<string, ReadonlyArray<number>>,
  save: () => void,
): ContinuationBudgetShape => {
  const keep = (threadId: ThreadId, recent: ReadonlyArray<number>) => {
    if (recent.length === 0) times.delete(threadId);
    else times.set(threadId, recent);
    save();
  };
  const recent = (threadId: ThreadId, now: number) =>
    recentContinuations(times.get(threadId) ?? [], now);
  return {
    recent,
    keep,
    spend: (threadId, maximum, now) => {
      const within = recent(threadId, now);
      if (within.length >= maximum) return false;
      keep(threadId, [...within, now]);
      return true;
    },
  };
};

const read = (file: string): Map<string, ReadonlyArray<number>> => {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Predicate.isObject(value)) return new Map();
    return new Map(
      Object.entries(value).flatMap(([threadId, times]) =>
        Array.isArray(times)
          ? [[threadId, times.filter((at): at is number => typeof at === "number")] as const]
          : [],
      ),
    );
  } catch {
    return new Map();
  }
};

/** The budget kept in `file`, so a restart of Gram doesn't hand every thread a fresh one. */
export const continuationBudgetAt = (file: string): ContinuationBudgetShape => {
  const times = read(file);
  return budgetOver(times, () => {
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(times)), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch (_unwritableTheBudgetHoldsForThisRunOnly) {}
  });
};

export class ContinuationBudget extends Context.Service<
  ContinuationBudget,
  ContinuationBudgetShape
>()("@gram/server/ContinuationBudget") {
  /** A budget for this run only: a Gram with no data folder. */
  static inMemory(): ContinuationBudgetShape {
    return budgetOver(new Map(), () => {});
  }

  /** The budget in Gram's data folder. */
  static layer(dataDir: string): Layer.Layer<ContinuationBudget> {
    return Layer.sync(ContinuationBudget, () =>
      continuationBudgetAt(join(dataDir, "continuations.json")),
    );
  }
}

/**
 * Whether Gram's boot may carry on the turn it cut in `threadId` by itself, under the holds a
 * machine restart keeps (`continuationHold`): not when the turn waited on the user's card, nor past
 * the budget. Spends from the budget when it may.
 */
export const takeBootContinuation = (
  runtimes: Pick<ThreadRuntimesShape, "cutAtBoot" | "continuationBudget">,
  threadId: ThreadId,
): Effect.Effect<boolean> =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const budget = runtimes.continuationBudget;
    const waitingOnUser = runtimes.cutAtBoot.some(
      (turn) => turn.threadId === threadId && turn.waitedOnUser === true,
    );
    const recent = budget?.recent(threadId, now) ?? [];
    if (continuationHold({ waitingOnUser, recent, now }) !== undefined) return false;
    budget?.spend(threadId, MACHINE_RESTART_CONTINUATIONS, now);
    return true;
  });
