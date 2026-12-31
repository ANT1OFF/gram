import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type { SqlClient } from "../platform/unstable.ts";
import { DAY_MS } from "../zone-time.ts";
import { loadThreads, namingThreads, threadsStillLate } from "./late-loading.ts";
import { pruneHistory } from "./history-prune.ts";
import { readOffLoop } from "./read-worker.ts";

const THREADS_AT_ONCE = 200;

const RESOLVED_WAITS_KEPT_MS = 30 * DAY_MS;

const NOT_CLOSED = "NOT IN (SELECT thread_id FROM closed_threads)";
const NOT_OPEN = "NOT IN (SELECT id FROM threads)";

const goneIn = (column: string, openKeeps: boolean) =>
  `${column} ${NOT_CLOSED}${openKeeps ? ` AND ${column} ${NOT_OPEN}` : ""}`;

const BY_THREAD = [
  { table: "closed_messages", openKeeps: false },
  { table: "closed_turns", openKeeps: false },
  { table: "side_answers", openKeeps: true },
  { table: "thread_plans", openKeeps: true },
  { table: "message_receipts", openKeeps: true },
] as const;

const threadsIn = ({ table, openKeeps }: (typeof BY_THREAD)[number]) =>
  `WITH RECURSIVE found(id) AS (
    SELECT min(thread_id) FROM ${table} WHERE thread_id > ?
    UNION ALL
    SELECT (SELECT min(thread_id) FROM ${table} WHERE thread_id > found.id) FROM found
      WHERE found.id IS NOT NULL
    LIMIT ${THREADS_AT_ONCE})
  SELECT id, ${goneIn("id", openKeeps)} AS gone FROM found WHERE id IS NOT NULL`;

/** What a clean-up may touch, given that the server runs meanwhile. */
export interface CleanUpBounds {
  readonly now: number;
  /** A thread's reports from after this are read by its orchestrator even when it is gone. */
  readonly startedAt: number;
  /**
   * The threads that left the closed ones since the start. One being reopened or moved is neither
   * open nor closed for a while, and its history is what brings it back.
   */
  readonly takenOut: ReadonlySet<string>;
}

const REPORTING_THREADS = `SELECT DISTINCT thread_id AS id FROM worker_reports
  WHERE ${goneIn("thread_id", true)}`;

const LONG_RESOLVED = `SELECT rowid AS id FROM wait_items WHERE resolved_at < ?`;

/** Every read of `cleanUp`, for the test that none reads the history from end to end. */
export const CLEANUP_READS: ReadonlyArray<string> = [
  ...BY_THREAD.map(threadsIn),
  REPORTING_THREADS,
];

const idsBut = (rows: ReadonlyArray<{ readonly id: string }>, not: ReadonlySet<string>) =>
  rows.map((row) => row.id).filter((id) => !not.has(id));

const LATE_GONE = `SELECT value AS id FROM json_each(?) WHERE value ${NOT_CLOSED}`;

const deleteOf =
  (sql: SqlClient.SqlClient, { table, openKeeps }: (typeof BY_THREAD)[number]) =>
  (gone: ReadonlyArray<string>) =>
    gone.length === 0
      ? Effect.void
      : sql.unsafe(
          `DELETE FROM ${table} WHERE thread_id IN (SELECT value FROM json_each(?))
            AND ${goneIn("thread_id", openKeeps)}`,
          [JSON.stringify(gone)],
        );

const cleanUpThreads = (sql: SqlClient.SqlClient, { startedAt, takenOut }: CleanUpBounds) =>
  Effect.gen(function* () {
    const late = threadsStillLate(sql).filter(({ closed }) => closed);
    if (late.length > 0) {
      const ids = JSON.stringify(late.map(({ id }) => id));
      const gone = idsBut(yield* sql.unsafe<{ id: string }>(LATE_GONE, [ids]), takenOut);
      yield* loadThreads(sql, gone);
      yield* deleteOf(sql, BY_THREAD[0])(gone);
    }
    for (const each of BY_THREAD) {
      const query = threadsIn(each);
      let after = "";
      for (;;) {
        const found = yield* readOffLoop<{ id: string; gone: number }>(query, [after]);
        const gone = idsBut(
          found.filter((row) => Number(row.gone) !== 0),
          takenOut,
        );
        yield* deleteOf(sql, each)(gone);
        const last = found.at(-1);
        if (last === undefined || found.length < THREADS_AT_ONCE) break;
        after = last.id;
      }
    }
    const reporting = idsBut(yield* readOffLoop<{ id: string }>(REPORTING_THREADS, []), takenOut);
    if (reporting.length > 0)
      yield* sql.unsafe(
        `DELETE FROM worker_reports WHERE thread_id IN (SELECT value FROM json_each(?))
          AND at < ? AND ${goneIn("thread_id", true)}`,
        [JSON.stringify(reporting), startedAt],
      );
  }).pipe(namingThreads);

const cleanUpWaits = (sql: SqlClient.SqlClient, before: number) =>
  Effect.gen(function* () {
    const old = yield* readOffLoop<{ id: number }>(LONG_RESOLVED, [before]);
    if (old.length === 0) return;
    const ids = JSON.stringify(old.map((row) => Number(row.id)));
    yield* sql`DELETE FROM wait_items
      WHERE rowid IN (SELECT value FROM json_each(${ids})) AND resolved_at < ${before}`;
  });

/**
 * Deletes what threads that are neither open nor closed left behind, waits resolved a month ago,
 * and history past its time. Once a start, after the server answers. The threads are found with one
 * index lookup each: these tables hold most of the database, and even their indexes take seconds to
 * read from a cold disk.
 */
export const cleanUp = (sql: SqlClient.SqlClient, bounds: CleanUpBounds) =>
  cleanUpThreads(sql, bounds).pipe(
    Effect.andThen(cleanUpWaits(sql, bounds.now - RESOLVED_WAITS_KEPT_MS)),
    Effect.catchCause((cause) =>
      Effect.logWarning("couldn't delete what gone threads left behind").pipe(
        Effect.annotateLogs({ cause: Cause.pretty(cause) }),
      ),
    ),
    Effect.andThen(pruneHistory(sql, bounds.now, bounds.takenOut)),
  );

/**
 * Deletes every message that shares its thread and id with a queued item. Looked up from the few
 * queued items: asked of each message, it read the whole table at every start.
 */
export const queuedMessagesCleanup = (sql: SqlClient.SqlClient) =>
  sql<{ thread_id: string }>`DELETE FROM messages
    WHERE (thread_id, id) IN (SELECT thread_id, id FROM queue_items)
    RETURNING thread_id`;
