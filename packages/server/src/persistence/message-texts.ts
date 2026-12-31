import { MESSAGE_USER, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import { readOffLoop } from "./read-worker.ts";

/** A place in a thread's messages in the order they last changed; `rev` alone can be shared. */
export interface TextCursor {
  readonly rev: number;
  readonly seq: number;
}

export const TEXTS_START: TextCursor = { rev: -1, seq: -1 };

/** What one message says, as `wordsOf` reads it: nothing else of its tools or files. */
export interface MessageTexts extends TextCursor {
  readonly id: string;
  readonly texts: ReadonlyArray<string>;
}

const SENT = `json_extract(p.value, '$.state') = 'output-available' AND (
        json_extract(p.value, '$.type') = 'tool-${MESSAGE_USER}'
        OR (json_extract(p.value, '$.type') = 'dynamic-tool'
          AND json_extract(p.value, '$.toolName') = '${MESSAGE_USER}'))`;

const TEXTS = `SELECT m.id AS id, m.rev AS rev, m.seq AS seq,
    CASE WHEN json_valid(m.message) THEN (
      SELECT json_group_array(
        CASE json_extract(p.value, '$.type') WHEN 'text' THEN json_extract(p.value, '$.text')
          ELSE json_extract(p.value, '$.input.text') END)
      FROM json_each(m.message, '$.parts') p
      WHERE (json_extract(p.value, '$.type') = 'text' AND json_type(p.value, '$.text') = 'text')
        OR (${SENT} AND json_type(p.value, '$.input.text') = 'text')
    ) ELSE '[]' END AS texts
  FROM thread_messages m
  WHERE m.rowid IN (
    SELECT rowid FROM messages INDEXED BY messages_thread_rev
    WHERE thread_id = ? AND rev >= ? AND (rev > ? OR seq > ?)
    ORDER BY rev, seq LIMIT ?)
  ORDER BY m.rev, m.seq`;

/**
 * Up to `limit` of a thread's messages changed after `after`, in the order they changed, as their
 * texts alone. SQLite picks the texts out, on the read worker when there is one, so a message's
 * tool output is neither copied to the event loop nor decoded there.
 */
export const messageTextsAfter = (
  threadId: ThreadId,
  after: TextCursor,
  limit: number,
): Effect.Effect<ReadonlyArray<MessageTexts>, SqlError, SqlClient.SqlClient> =>
  readOffLoop<{ id: string; rev: number; seq: number; texts: string }>(TEXTS, [
    threadId,
    after.rev,
    after.rev,
    after.seq,
    limit,
  ]).pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        id: row.id,
        rev: Number(row.rev),
        seq: Number(row.seq),
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the query builds this array, of strings alone
        texts: JSON.parse(row.texts) as ReadonlyArray<string>,
      })),
    ),
  );
