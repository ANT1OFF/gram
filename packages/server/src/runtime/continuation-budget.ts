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
  /**
   * As `spend`, but says `unsaved` when the spend was counted for this run only because it could not
   * be written: a caller whose continuation would outlive the run (Gram's boot) refuses then.
   */
  readonly spendDurably: (
    threadId: ThreadId,
    maximum: number,
    now: number,
  ) => "spent" | "full" | "unsaved";
}

const budgetOver = (
  times: Map<string, ReadonlyArray<number>>,
  save: () => boolean,
): ContinuationBudgetShape => {
  const keep = (threadId: ThreadId, recent: ReadonlyArray<number>) => {
    if (recent.length === 0) times.delete(threadId);
    else times.set(threadId, recent);
    return save();
  };
  const recent = (threadId: ThreadId, now: number) =>
    recentContinuations(times.get(threadId) ?? [], now);
  const spendDurably = (threadId: ThreadId, maximum: number, now: number) => {
    const within = recent(threadId, now);
    if (within.length >= maximum) return "full" as const;
    return keep(threadId, [...within, now]) ? ("spent" as const) : ("unsaved" as const);
  };
  return {
    recent,
    keep: (threadId, kept) => void keep(threadId, kept),
    spend: (threadId, maximum, now) => spendDurably(threadId, maximum, now) !== "full",
    spendDurably,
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
      return true;
    } catch {
      return false;
    }
  });
};

export class ContinuationBudget extends Context.Service<
  ContinuationBudget,
  ContinuationBudgetShape
>()("@gram/server/ContinuationBudget") {
  /** A budget for this run only: a Gram with no data folder. */
  static inMemory(): ContinuationBudgetShape {
    return budgetOver(new Map(), () => true);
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
 * the budget, nor when its spend can't be saved, since a resume that crashes Gram would otherwise
 * be granted again at every boot. Spends from the budget when it may. `asksAgain`: a turn that
 * waited on a card goes on too, its card gone with the restart, to ask once more.
 */
export const takeBootContinuation = (
  runtimes: Pick<ThreadRuntimesShape, "cutAtBoot" | "continuationBudget">,
  threadId: ThreadId,
  asksAgain = false,
): Effect.Effect<boolean> =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const budget = runtimes.continuationBudget;
    const waitingOnUser =
      !asksAgain &&
      runtimes.cutAtBoot.some((turn) => turn.threadId === threadId && turn.waitedOnUser === true);
    const recent = budget?.recent(threadId, now) ?? [];
    if (continuationHold({ waitingOnUser, recent, now }) !== undefined)
      return Effect.succeed(false);
    const spent = budget?.spendDurably(threadId, MACHINE_RESTART_CONTINUATIONS, now) ?? "spent";
    if (spent === "unsaved")
      return Effect.logWarning(
        "a cut turn waits for the user: its continuation budget couldn't be saved",
      ).pipe(Effect.annotateLogs({ threadId }), Effect.as(false));
    return Effect.succeed(spent === "spent");
  }).pipe(Effect.flatten);
