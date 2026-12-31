import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";

const TOKENIZE = "tokenize = 'unicode61 remove_diacritics 2'";

const parts = (message: string) =>
  `json_each(CASE WHEN json_valid(${message}) THEN ${message} ELSE '{}' END, '$.parts') p`;

export const bodyOf = (
  message: string,
) => `(SELECT group_concat(json_extract(p.value, '$.text'), char(10))
  FROM ${parts(message)}
  WHERE json_extract(p.value, '$.type') IN ('text', 'reasoning'))`;

/** What search finds a message's tool calls by; with `most`, only so many characters of an input. */
export const toolsOf = (message: string, most?: number) => `(SELECT group_concat(
    CASE WHEN json_extract(p.value, '$.type') = 'dynamic-tool' THEN json_extract(p.value, '$.toolName')
      ELSE substr(json_extract(p.value, '$.type'), 6) END
      || ' ' || ${most === undefined ? "" : "substr("}COALESCE(json_extract(p.value, '$.input'), '')${
        most === undefined ? "" : `, 1, ${most})`
      },
    char(10))
  FROM ${parts(message)}
  WHERE json_extract(p.value, '$.type') LIKE 'tool-%' OR json_extract(p.value, '$.type') = 'dynamic-tool')`;

const titleOf = (data: string) =>
  `CASE WHEN json_valid(${data}) THEN json_extract(${data}, '$.title') END`;

const indexMessage = (row: "new") =>
  `INSERT INTO message_search (rowid, thread_id, message_id, body, tools)
    VALUES (${row}.rowid, ${row}.thread_id, ${row}.id, ${bodyOf(`${row}.message`)}, ${toolsOf(`${row}.message`)});`;

const indexTitle = (row: "new") =>
  `INSERT INTO thread_title_search (rowid, thread_id, title)
    VALUES (${row}.rowid, ${row}.id, ${titleOf(`${row}.data`)});`;

/**
 * The indexes and the triggers that keep them. A streaming reply is the exception: re-indexing it
 * on each save was about two thirds of a save's cost, since FTS5 deletes and re-tokenizes the whole
 * growing body every time. Its saves go to `message_progress` (`message-progress.ts`) and leave this
 * row alone; the feed writer refreshes it now and then (`SEARCH_REFRESH_MS`) and when it settles.
 * An older Gram stored each save here with its feed revision in `messages.search_pending`, and the
 * update trigger skips a write that moved the mark.
 *
 * Every other write indexes the row: one that clears the mark (a refresh, a settle, or the startup
 * sweep in `search-catch-up.ts`), and one that leaves it as it was. Revisions only grow, so a
 * skipped save always moves the mark, and a marked row is exactly one whose index is behind.
 */
export const searchSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const statements = [
    `CREATE VIRTUAL TABLE message_search USING fts5(
      thread_id UNINDEXED, message_id UNINDEXED, body, tools, ${TOKENIZE})`,
    `CREATE VIRTUAL TABLE thread_title_search USING fts5(thread_id UNINDEXED, title, ${TOKENIZE})`,
    `CREATE INDEX messages_search_pending ON messages(search_pending)
      WHERE search_pending IS NOT NULL`,

    `CREATE TRIGGER messages_search_insert AFTER INSERT ON messages BEGIN ${indexMessage("new")} END`,
    `CREATE TRIGGER messages_search_update AFTER UPDATE OF message, search_pending ON messages
      WHEN new.search_pending IS NULL OR new.search_pending IS old.search_pending BEGIN
        DELETE FROM message_search WHERE rowid = old.rowid;
        ${indexMessage("new")}
      END`,
    `CREATE TRIGGER messages_search_delete AFTER DELETE ON messages BEGIN
      DELETE FROM message_search WHERE rowid = old.rowid;
    END`,

    `CREATE TRIGGER threads_search_insert AFTER INSERT ON threads BEGIN ${indexTitle("new")} END`,
    `CREATE TRIGGER threads_search_update AFTER UPDATE OF data ON threads BEGIN
      DELETE FROM thread_title_search WHERE rowid = old.rowid;
      ${indexTitle("new")}
    END`,
    `CREATE TRIGGER threads_search_delete AFTER DELETE ON threads BEGIN
      DELETE FROM thread_title_search WHERE rowid = old.rowid;
    END`,
  ];
  for (const statement of statements) yield* sql.unsafe(statement);
});
