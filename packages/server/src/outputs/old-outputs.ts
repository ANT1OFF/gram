import { dirname } from "node:path";
import { trimsOldOutputs, type ThreadId, type ThreadSummary } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { diskSpaceAt } from "../git/storage.ts";
import { ServerRecords } from "../persistence/server-records.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { DAY_MS } from "../zone-time.ts";

/**
 * Labs (`workspaces.trimOldOutputs`, off by default): once a thread has been left for days, what its
 * tools answered is cut to how it ended, for good, and search keeps the start of each tool's input.
 * What people and agents wrote stays, as does which tools ran, with what input and how it went. The
 * agent's own session file is another file, so a thread taken up again still knows it all.
 */

/** Idle days before a thread another thread started is cut, and the messages of subagents. */
export const WORKER_DAYS = 2;
/** Idle days before any other thread is. */
export const THREAD_DAYS = 30;

/** How much of a thread is cut: all its messages, or only those its subagents wrote. */
export type CutScope = "all" | "subagents";

/** What was cut of a thread: how far, and as it was when last used. */
export interface CutThread {
  readonly activityAt: number;
  readonly scope: CutScope;
}

/** What the sweep needs of the database. */
export interface OldOutputRows {
  /** Cuts the next few messages after `after`; answers where it stopped, `undefined` at the end. */
  readonly cut: (
    threadId: ThreadId,
    scope: CutScope,
    after: number,
  ) => Effect.Effect<{ readonly next: number | undefined; readonly bytes: number }>;
  readonly cutThreads: Effect.Effect<ReadonlyMap<string, CutThread>>;
  readonly rememberCut: (threads: ReadonlyMap<string, CutThread>) => Effect.Effect<void>;
  /** The file's size, and how much of it holds nothing. */
  readonly room: Effect.Effect<{ readonly bytes: number; readonly free: number }>;
  /**
   * Writes the database anew without its empty pages. Every other write waits until it is done.
   * Messages keep the rowid that search and the parts table name them by: SQLite's VACUUM gives new
   * ones only to a table without an index.
   */
  readonly giveBack: Effect.Effect<void>;
}

/** What of a thread is due at `now`, if anything. */
export const cutDue = (
  { thread, status }: Pick<ThreadSummary, "thread" | "status">,
  done: CutThread | undefined,
  now: number,
): CutScope | undefined => {
  if (status !== "cold") return undefined;
  const days = (now - thread.lastActivityAt) / DAY_MS;
  if (days < WORKER_DAYS) return undefined;
  const scope = thread.spawnedBy !== undefined || days >= THREAD_DAYS ? "all" : "subagents";
  const isDone =
    done !== undefined &&
    done.activityAt === thread.lastActivityAt &&
    (done.scope === "all" || done.scope === scope);
  return isDone ? undefined : scope;
};

const LEAST_FREE_BYTES = 100 * 1024 * 1024;
const LEAST_FREE_SHARE = 0.2;
const QUIET_MS = 60 * 60_000;

/**
 * Whether to write the database anew: a fifth of it is empty, no thread was used for an hour, since
 * it holds up every write for up to a few minutes, and the disk has room for two more copies.
 */
export const isWorthGivingBack = (facts: {
  readonly bytes: number;
  readonly free: number;
  readonly diskFree: number | undefined;
  readonly lastUsedAt: number;
  readonly working: number;
  readonly now: number;
}): boolean =>
  facts.free >= LEAST_FREE_BYTES &&
  facts.free >= facts.bytes * LEAST_FREE_SHARE &&
  facts.working === 0 &&
  facts.now - facts.lastUsedAt >= QUIET_MS &&
  facts.diskFree !== undefined &&
  facts.diskFree >= facts.bytes * 2;

const PAUSE = Duration.millis(25);

/**
 * One pass over every thread. Turning the setting off ends it at the next thread. A thread used or
 * closed meanwhile is left where it was, for the next pass to judge afresh.
 */
export const cutOldOutputs = (databaseFile: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const runtimes = yield* ThreadRuntimes;
    const { oldOutputs } = yield* ServerRecords;
    const isOn = Effect.map(store.getSettings, trimsOldOutputs);
    if (!(yield* isOn)) return;
    const before = yield* oldOutputs.cutThreads;
    const summaries = yield* runtimes.snapshot;
    const here = new Set<string>(summaries.map(({ thread }) => thread.id));
    const done = new Map([...before].filter(([id]) => here.has(id)));
    let threads = 0;
    let bytes = 0;
    const cutThread = ({ thread }: ThreadSummary, scope: CutScope) =>
      Effect.gen(function* () {
        let after: number | undefined = -1;
        while (after !== undefined) {
          const from: number = after;
          const step = yield* runtimes.whileAtRest(
            thread.id,
            oldOutputs.cut(thread.id, scope, from),
            {
              stillHolds: (now) => now.lastActivityAt === thread.lastActivityAt,
            },
          );
          bytes += step.bytes;
          after = step.next;
          yield* Effect.sleep(PAUSE);
        }
        done.set(thread.id, { activityAt: thread.lastActivityAt, scope });
        threads += 1;
      });
    const pass = Effect.gen(function* () {
      for (const summary of summaries) {
        const scope = cutDue(summary, done.get(summary.thread.id), Date.now());
        if (scope === undefined) continue;
        if (!(yield* isOn)) return;
        yield* cutThread(summary, scope).pipe(Effect.option);
      }
    });
    yield* pass.pipe(
      Effect.ensuring(
        Effect.suspend(() => (threads === 0 ? Effect.void : oldOutputs.rememberCut(done))),
      ),
    );
    if (threads > 0)
      yield* Effect.logInfo("old outputs: cut").pipe(Effect.annotateLogs({ threads, bytes }));

    if (!(yield* isOn)) return;
    const room = yield* oldOutputs.room;
    const disk = yield* diskSpaceAt(dirname(databaseFile));
    const used = (yield* runtimes.snapshot).map(({ thread }) => thread.lastActivityAt);
    const isWorth = isWorthGivingBack({
      ...room,
      diskFree: disk?.freeBytes,
      lastUsedAt: used.reduce((latest, at) => Math.max(latest, at), 0),
      working: (yield* runtimes.working).length,
      now: Date.now(),
    });
    if (!isWorth) return;
    const started = Date.now();
    yield* oldOutputs.giveBack;
    const after = yield* oldOutputs.room;
    yield* Effect.logInfo("old outputs: gave disk back").pipe(
      Effect.annotateLogs({ before: room.bytes, after: after.bytes, ms: Date.now() - started }),
    );
  });

const FIRST_AFTER = Duration.minutes(15);
const EVERY = Duration.hours(1);

/** Runs `cutOldOutputs` hourly while the server is up. */
export const oldOutputsLive = (
  databaseFile: string,
): Layer.Layer<never, never, ThreadStore | ThreadRuntimes | ServerRecords> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const pass = cutOldOutputs(databaseFile).pipe(
        Effect.catchCause(() => Effect.logWarning("old outputs: a pass failed")),
      );
      yield* Effect.sleep(FIRST_AFTER).pipe(
        Effect.andThen(pass.pipe(Effect.repeat(Schedule.spaced(EVERY)))),
        Effect.forkScoped,
      );
    }),
  );
