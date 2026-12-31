import type { GramUIMessage, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { SqlClient, type SqlError } from "../platform/unstable.ts";

/** What a message gained since it was last stored; each entry replaces what is stored in its place. */
export interface MessageDelta {
  /** The parts that are new or changed, by their place in the message. */
  readonly parts: ReadonlyArray<{ readonly at: number; readonly part: unknown }>;
  /** The metadata that is new or changed, `toolTimes` aside. */
  readonly metadata: Readonly<Record<string, unknown>>;
  /** The entries of `metadata.toolTimes` that are new or changed. */
  readonly toolTimes: Readonly<Record<string, unknown>>;
}

const METADATA = -1;
const TOOL_TIME = -2;

const pieces = (at: number) =>
  `(SELECT group_concat(json_quote(name) || ':' || json, ',' ORDER BY rowid) FROM message_progress
      WHERE thread_id = m.thread_id AND message_id = m.id AND at = ${at})`;

const ASSEMBLED = `'{"id":' || json_quote(m.id) || ',"role":' || json_quote(m.role) || ',"parts":['
    || COALESCE((SELECT group_concat(json, ',' ORDER BY at) FROM message_progress
        WHERE thread_id = m.thread_id AND message_id = m.id AND at >= 0), '') || ']'
    || COALESCE(',"metadata":{' || NULLIF(concat_ws(',', ${pieces(METADATA)},
        '"toolTimes":{' || ${pieces(TOOL_TIME)} || '}'), '') || '}', '') || '}'`;

/**
 * `0038_message_progress`: a message still being written keeps its parts in rows of their own, so
 * each save writes only what is new. `messages.progress` marks such a message with the revision it was
 * opened at; its `message` is then an older copy, which the search and part indexes were made from.
 * `thread_messages` reads every message whole. Its rows go when it is stored whole again.
 */
export const messageProgress = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const statements = [
    `ALTER TABLE messages ADD COLUMN progress INTEGER`,
    `CREATE INDEX messages_progress ON messages(progress) WHERE progress IS NOT NULL`,
    `CREATE TABLE message_progress (
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      name TEXT NOT NULL,
      json TEXT NOT NULL,
      PRIMARY KEY (thread_id, message_id, at, name),
      FOREIGN KEY (thread_id, message_id) REFERENCES messages(thread_id, id) ON DELETE CASCADE
    )`,
    `CREATE TRIGGER messages_progress_over AFTER UPDATE OF progress ON messages
      WHEN old.progress IS NOT NULL BEGIN
        DELETE FROM message_progress WHERE thread_id = old.thread_id AND message_id = old.id;
      END`,
    `CREATE VIEW thread_messages AS SELECT m.rowid AS rowid, m.thread_id, m.id, m.seq, m.role,
      m.turn_id, m.rev, m.progress,
      CASE WHEN m.progress IS NULL THEN m.message ELSE ${ASSEMBLED} END AS message
      FROM messages m`,
  ];
  for (const statement of statements) yield* sql.unsafe(statement);
});

const rowsOf = ({ parts, metadata, toolTimes }: MessageDelta) =>
  [
    ...parts.map(({ at, part }) => [at, "", part] as const),
    ...Object.entries(metadata).map(([name, value]) => [METADATA, name, value] as const),
    ...Object.entries(toolTimes).map(([name, value]) => [TOOL_TIME, name, value] as const),
  ].filter(([, , value]) => value !== undefined);

/** The store's operations on a message that is still being written. */
export interface MessageProgressStore {
  /**
   * Stores a message that goes on: whole, and open for `appendToMessage`. Takes the place of any
   * stored under its id. Returns the thread's feed revision the write took.
   */
  openMessage(threadId: ThreadId, message: GramUIMessage, turnId?: string): Effect.Effect<number>;
  /**
   * Adds what an open message gained, in one statement. Takes no feed revision: a client has the
   * rest of an open message from the live feed. `false`, with nothing written, when the message
   * isn't open here, for the caller to store it whole.
   */
  appendToMessage(
    threadId: ThreadId,
    messageId: string,
    delta: MessageDelta,
  ): Effect.Effect<boolean>;
  /**
   * Adds the last an open message gained and closes it, indexed for search. Returns the feed
   * revision the write took, or `undefined`, with nothing written, when the message isn't open here.
   */
  settleMessage(
    threadId: ThreadId,
    messageId: string,
    delta: MessageDelta,
  ): Effect.Effect<number | undefined>;
  /**
   * Sets `entries` in a stored message's metadata, and answers the message as it then reads with
   * the feed revision the write took; `undefined` when it isn't stored or can't be read.
   */
  stampMessage(
    threadId: ThreadId,
    messageId: string,
    entries: Readonly<Record<string, unknown>>,
  ): Effect.Effect<{ readonly message: GramUIMessage; readonly rev: number } | undefined>;
  /**
   * Brings the search index and part types of an open message up to what is stored of it. Takes no
   * feed revision. `false` when another connection held the write lock past the busy timeout, for
   * the caller to try again later.
   */
  refreshSearch(threadId: ThreadId, messageId: string): Effect.Effect<boolean>;
}

/** The SQL of `MessageProgressStore` that runs inside the store's own transactions. */
export const messageProgressRows = (sql: SqlClient.SqlClient) => {
  const append = (threadId: string, messageId: string, delta: MessageDelta) => {
    const rows = rowsOf(delta);
    return rows.length === 0
      ? sql<{ open: number }>`SELECT 1 AS open FROM messages
          WHERE thread_id = ${threadId} AND id = ${messageId} AND progress IS NOT NULL`.pipe(
          Effect.map((found) => found.length > 0),
        )
      : sql<{ at: number }>`INSERT INTO message_progress (thread_id, message_id, at, name, json)
          SELECT m.thread_id, m.id, e.value ->> 0, e.value ->> 1, e.value -> 2
          FROM messages m, json_each(${JSON.stringify(rows)}) e
          WHERE m.thread_id = ${threadId} AND m.id = ${messageId} AND m.progress IS NOT NULL
          ON CONFLICT (thread_id, message_id, at, name) DO UPDATE SET json = excluded.json
          RETURNING at`.pipe(Effect.map((written) => written.length > 0));
  };
  return {
    append,
    /** Gives a message just stored whole and marked open the rows it goes on in. */
    open: (threadId: string, { id, metadata }: GramUIMessage) =>
      Effect.gen(function* () {
        yield* sql`INSERT INTO message_progress (thread_id, message_id, at, name, json)
          SELECT m.thread_id, m.id, p.key, '', p.value FROM messages m, json_each(m.message, '$.parts') p
          WHERE m.thread_id = ${threadId} AND m.id = ${id}`;
        const { toolTimes = {}, ...rest } = metadata ?? {};
        yield* append(threadId, id, { parts: [], metadata: rest, toolTimes });
      }),
    /** Stores an open message whole again; its rows go with the mark. */
    settle: (threadId: string, messageId: string, rev: number) =>
      sql`UPDATE messages SET rev = ${rev}, search_pending = NULL, progress = NULL,
          message = (SELECT v.message FROM thread_messages v
            WHERE v.thread_id = messages.thread_id AND v.id = messages.id)
        WHERE thread_id = ${threadId} AND id = ${messageId}`,
    refresh: (threadId: string, messageId: string) =>
      sql`UPDATE messages SET search_pending = NULL,
          message = (SELECT v.message FROM thread_messages v
            WHERE v.thread_id = messages.thread_id AND v.id = messages.id)
        WHERE thread_id = ${threadId} AND id = ${messageId} AND progress IS NOT NULL`,
    stamp: (
      threadId: string,
      messageId: string,
      rev: number,
      entries: Readonly<Record<string, unknown>>,
    ) => {
      const stamps = Object.entries(entries).filter(([, value]) => value !== undefined);
      const changes = stamps.map(
        ([name, value]) =>
          sql`, ${`$.metadata.${JSON.stringify(name)}`}, json(${JSON.stringify(value)})`,
      );
      return sql<{ id: string; message: string }>`UPDATE messages SET rev = ${rev},
          search_pending = NULL, progress = NULL,
          message = json_set((SELECT v.message FROM thread_messages v
            WHERE v.thread_id = messages.thread_id AND v.id = messages.id)${sql.join("", false)(changes)})
        WHERE thread_id = ${threadId} AND id = ${messageId} AND json_valid(message)
        RETURNING id, message`;
    },
  };
};

/**
 * The messages a start finds open, which nothing writes any more, stored whole a few at a time. Each
 * takes a feed revision, for a client that last heard of it when it was opened.
 */
export const settleLeftOpen = (
  sql: SqlClient.SqlClient,
  atOnce: number,
): Effect.Effect<Effect.Effect<boolean, SqlError>, SqlError> =>
  sql<{ rowid: number }>`SELECT rowid FROM messages WHERE progress IS NOT NULL ORDER BY rowid`.pipe(
    Effect.map((left) => {
      const rows = left.map((row) => Number(row.rowid));
      return Effect.gen(function* () {
        const batch = rows.slice(0, atOnce);
        if (batch.length === 0) return false;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            for (const rowid of batch) {
              yield* sql`UPDATE feed_revision SET rev = rev + 1`;
              const [settled] = yield* sql<{ id: string }>`UPDATE messages
                SET search_pending = NULL, progress = NULL, rev = (SELECT rev FROM feed_revision),
                  message = (SELECT v.message FROM thread_messages v WHERE v.rowid = messages.rowid)
                WHERE rowid = ${rowid} AND progress IS NOT NULL RETURNING thread_id AS id`;
              if (settled !== undefined)
                yield* sql`UPDATE threads SET feed_rev = (SELECT rev FROM feed_revision)
                  WHERE id = ${settled.id}`;
            }
          }),
        );
        rows.splice(0, atOnce);
        return true;
      });
    }),
  );
