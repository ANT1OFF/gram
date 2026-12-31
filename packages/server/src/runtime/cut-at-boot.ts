import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ThreadId, TurnId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { ThreadStoreShape, TurnRecord } from "../persistence/thread-store.ts";
import { ContinuationBudget } from "./continuation-budget.ts";
import type { TurnHooksShape } from "./hooks.ts";
import { cardsToKeep, KeptAnswersRecord } from "./kept-cards.ts";
import { OutwardTurns } from "./outward-turns.ts";

/**
 * How long a turn a boot closed waits in the record for a boot that gets to tell of it. Past this,
 * a later boot leaves it out: its worker was dealt with some other way, or long since stale.
 */
export const CUT_AT_BOOT_KEEP_MS = 60 * 60_000;

/** A turn a boot closed, with whether it waited on the user's card then. */
export type CutTurn = TurnRecord & { readonly waitedOnUser?: true };

export interface CutAtBootRecordShape {
  /**
   * The turns this boot closed, `closed`, with those an earlier boot closed and recorded but
   * stopped before telling of (`settle` never ran), within `CUT_AT_BOOT_KEEP_MS` of `now`; all of
   * them recorded until `settle`. An update whose first stop is refused relaunches the old server
   * for a moment, and that boot closes the open turns: without the record the next one sees none.
   */
  readonly merge: (closed: ReadonlyArray<CutTurn>, now: number) => ReadonlyArray<CutTurn>;
  /** Forgets the record, once a boot has told of every turn in it. */
  readonly settle: () => void;
}

const off: CutAtBootRecordShape = { merge: (closed) => closed, settle: () => {} };

const isRecord = (value: unknown): value is TurnRecord =>
  Predicate.isObject(value) &&
  typeof value["id"] === "string" &&
  typeof value["threadId"] === "string" &&
  typeof value["startedAt"] === "number" &&
  typeof value["endedAt"] === "number";

const read = (file: string): ReadonlyArray<CutTurn> => {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(value)) return [];
    return value.filter(isRecord).map((turn) => ({
      id: TurnId.make(turn.id),
      threadId: ThreadId.make(turn.threadId),
      startedAt: turn.startedAt,
      endedAt: turn.endedAt,
      reason: "interrupted" as const,
      ...("waitedOnUser" in turn && turn.waitedOnUser === true
        ? { waitedOnUser: true as const }
        : {}),
    }));
  } catch {
    return [];
  }
};

/** The record kept in `file`. */
export const cutAtBootRecordAt = (file: string): CutAtBootRecordShape => ({
  merge: (closed, now) => {
    const ids = new Set(closed.map((turn) => turn.id));
    const earlier = read(file).filter(
      (turn) => !ids.has(turn.id) && now - (turn.endedAt ?? now) < CUT_AT_BOOT_KEEP_MS,
    );
    const all = [...earlier, ...closed];
    try {
      if (all.length === 0) rmSync(file, { force: true });
      else {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(`${file}.tmp`, JSON.stringify(all), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
      }
    } catch (_unwritableTheNextBootSeesOnlyItsOwn) {}
    return all;
  },
  settle: () => {
    try {
      rmSync(file, { force: true });
    } catch (_leftForTheKeepWindowToDrop) {}
  },
});

export class CutAtBootRecord extends Context.Service<CutAtBootRecord, CutAtBootRecordShape>()(
  "@gram/server/CutAtBootRecord",
) {
  /** No record: a boot tells only of the turns it closed itself. */
  static readonly off: CutAtBootRecordShape = off;

  /** The record in Gram's data folder. */
  static layer(dataDir: string): Layer.Layer<CutAtBootRecord> {
    return Layer.succeed(CutAtBootRecord, cutAtBootRecordAt(join(dataDir, "cut-at-boot.json")));
  }
}

/**
 * A boot's closing of the turns the previous run left open: each closed `interrupted`, marked
 * `waitedOnUser` when it had an approval, question or plan open (read before the requests are
 * cleared), and merged with what `record` kept from earlier boots that never told of theirs, each
 * of those only while it is still its thread's last turn. `closed` is what this boot closed itself.
 * With `keepsCards`, the cards that outlive a restart stay (`keptCards`); every other is dropped.
 */
export const closeAtBoot = (
  store: Pick<
    ThreadStoreShape,
    "closeOpenTurns" | "openRequests" | "clearRequests" | "removeRequest" | "lastTurn"
  >,
  record: CutAtBootRecordShape,
  survivors: ReadonlySet<ThreadId>,
  keepsCards = false,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const closed: Array<CutTurn> = [];
    const asking = yield* store.openRequests;
    for (const turn of yield* store.closeOpenTurns(now, survivors)) {
      closed.push(asking.has(turn.threadId) ? { ...turn, waitedOnUser: true } : turn);
    }
    const keptCards = keepsCards ? cardsToKeep(asking) : [];
    if (keptCards.length === 0) yield* store.clearRequests();
    else
      for (const [threadId, requests] of asking)
        for (const { id, outlives } of requests)
          if (outlives === undefined) yield* store.removeRequest(threadId, id);
    const told = yield* Effect.filter(record.merge(closed, now), (turn) =>
      closed.some((own) => own.id === turn.id)
        ? Effect.succeed(true)
        : store.lastTurn(turn.threadId).pipe(Effect.map((last) => last?.id === turn.id)),
    );
    return { closed, told, keptCards };
  });

/**
 * Logs the turns this boot closed (`closeAtBoot`'s `closed`) and runs each one's end checkpoint
 * (`TurnHooks.onTurnEnd`, `interrupted`); a checkpoint that fails is logged.
 */
export const endCutTurns = (
  store: Pick<ThreadStoreShape, "getThread">,
  hooks: Pick<TurnHooksShape, "onTurnEnd">,
  closed: ReadonlyArray<CutTurn>,
) =>
  Effect.gen(function* () {
    if (closed.length > 0) {
      yield* Effect.logInfo("closed turns the previous run left open").pipe(
        Effect.annotateLogs({ turns: closed.length }),
      );
    }
    yield* Effect.forEach(
      closed,
      (turn) =>
        store.getThread(turn.threadId).pipe(
          Effect.flatMap((thread) =>
            hooks.onTurnEnd(turn.threadId, turn.id, thread.checkout.path, "interrupted", false),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("end checkpoint for a cut-off turn failed").pipe(
              Effect.annotateLogs({ threadId: turn.threadId, cause: Cause.pretty(cause) }),
            ),
          ),
        ),
      { discard: true },
    );
  });

/**
 * What this boot was given to carry across Gram's restarts: the cut-turn record, the answers to
 * cards that outlived a restart, the continuation budget and the record of what each open turn did outwardly, or none kept and a budget for this
 * run where nothing provides them.
 */
export const bootRecordsHere = Effect.gen(function* () {
  const cutRecord =
    Option.getOrUndefined(yield* Effect.serviceOption(CutAtBootRecord)) ?? CutAtBootRecord.off;
  const continuationBudget =
    Option.getOrUndefined(yield* Effect.serviceOption(ContinuationBudget)) ??
    ContinuationBudget.inMemory();
  const outwardTurns =
    Option.getOrUndefined(yield* Effect.serviceOption(OutwardTurns)) ?? OutwardTurns.off();
  const keptAnswers =
    Option.getOrUndefined(yield* Effect.serviceOption(KeptAnswersRecord)) ??
    KeptAnswersRecord.inMemory();
  return { cutRecord, continuationBudget, outwardTurns, keptAnswers };
});
