import type { SqlClient } from "../platform/unstable.ts";

/**
 * Deletes what a thread that is neither open nor closed any more left behind. Every start runs
 * these, and some of the tables hold most of the database, so each finds its rows from an index: a
 * scan of the table itself read all of it from a cold disk before the server answered.
 */
export const orphanCleanups = (sql: SqlClient.SqlClient) => [
  sql`DELETE FROM closed_messages WHERE rowid IN (
    SELECT rowid FROM closed_messages
    WHERE thread_id NOT IN (SELECT thread_id FROM closed_threads))`,
  sql`DELETE FROM closed_turns WHERE rowid IN (
    SELECT rowid FROM closed_turns
    WHERE thread_id NOT IN (SELECT thread_id FROM closed_threads))`,
  sql`DELETE FROM side_answers WHERE rowid IN (
    SELECT rowid FROM side_answers
    WHERE thread_id NOT IN (SELECT id FROM threads)
      AND thread_id NOT IN (SELECT thread_id FROM closed_threads))`,
  sql`DELETE FROM worker_reports WHERE seq IN (
    SELECT seq FROM worker_reports
    WHERE thread_id NOT IN (SELECT id FROM threads)
      AND thread_id NOT IN (SELECT thread_id FROM closed_threads))`,
  sql`DELETE FROM thread_plans
    WHERE thread_id NOT IN (SELECT id FROM threads)
      AND thread_id NOT IN (SELECT thread_id FROM closed_threads)`,
  sql`DELETE FROM message_receipts WHERE seq IN (
    SELECT seq FROM message_receipts
    WHERE thread_id NOT IN (SELECT id FROM threads)
      AND thread_id NOT IN (SELECT thread_id FROM closed_threads))`,
];

/**
 * Deletes every message that shares its thread and id with a queued item. Looked up from the few
 * queued items: asked of each message, it read the whole table at every start.
 */
export const queuedMessagesCleanup = (sql: SqlClient.SqlClient) =>
  sql<{ thread_id: string }>`DELETE FROM messages
    WHERE (thread_id, id) IN (SELECT thread_id, id FROM queue_items)
    RETURNING thread_id`;
