import * as Effect from "effect/Effect";
import type { CutThread, OldOutputRows } from "../outputs/old-outputs.ts";
import { shortenedMessage } from "../outputs/shorten-output.ts";
import type { SqlClient } from "../platform/unstable.ts";
import { bodyOf, toolsOf } from "./search-schema.ts";

const KEY = "old-outputs-cut-v1";
const BATCH = 4;
const LEAST_BYTES = 1_000;
const SEARCHED_INPUT = 500;

const isCutThread = (value: unknown): value is CutThread =>
  typeof value === "object" &&
  value !== null &&
  "activityAt" in value &&
  typeof value.activityAt === "number" &&
  "scope" in value &&
  (value.scope === "all" || value.scope === "subagents");

const cutThreadsIn = (stored: string | undefined): ReadonlyMap<string, CutThread> => {
  try {
    const kept: unknown = JSON.parse(stored ?? "{}");
    if (typeof kept !== "object" || kept === null) return new Map();
    return new Map(
      Object.entries(kept).filter((each): each is [string, CutThread] => isCutThread(each[1])),
    );
  } catch {
    return new Map();
  }
};

/** `OldOutputRows` in Gram's SQLite database. */
export const oldOutputRows = (sql: SqlClient.SqlClient): OldOutputRows => {
  const pragma = (name: "page_count" | "page_size" | "freelist_count") =>
    Effect.map(sql.unsafe<Record<string, number>>(`PRAGMA ${name}`), ([row]) =>
      Number(row?.[name] ?? 0),
    );
  const indexStartOfInputs = (rowid: number) =>
    Effect.gen(function* () {
      yield* sql`DELETE FROM message_search WHERE rowid = ${rowid}`;
      yield* sql.unsafe(
        `INSERT INTO message_search (rowid, thread_id, message_id, body, tools)
          SELECT m.rowid, m.thread_id, m.id, ${bodyOf("m.message")},
            ${toolsOf("m.message", SEARCHED_INPUT)}
          FROM messages m WHERE m.rowid = ?`,
        [rowid],
      );
    });
  return {
    cut: (threadId, scope, after) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql<{ rowid: number; seq: number; message: string }>`
              SELECT rowid, seq, message FROM messages
              WHERE thread_id = ${threadId} AND seq > ${after} AND role = 'assistant'
                AND progress IS NULL AND search_pending IS NULL
                AND octet_length(message) > ${LEAST_BYTES}
                AND (${scope} = 'all' OR (json_valid(message)
                  AND json_extract(message, '$.metadata.parentToolUseId') IS NOT NULL))
              ORDER BY seq LIMIT ${BATCH}`;
            let bytes = 0;
            for (const { rowid, message } of rows) {
              const shortened = shortenedMessage(message);
              if (shortened !== undefined) {
                yield* sql`UPDATE messages SET message = ${shortened} WHERE rowid = ${rowid}`;
                bytes += Buffer.byteLength(message) - Buffer.byteLength(shortened);
              }
              yield* indexStartOfInputs(rowid);
            }
            return { next: rows.length < BATCH ? undefined : rows.at(-1)?.seq, bytes };
          }),
        )
        .pipe(Effect.orDie),
    cutThreads: sql<{ value: string }>`SELECT value FROM settings WHERE key = ${KEY}`.pipe(
      Effect.map(([row]) => cutThreadsIn(row?.value)),
      Effect.orDie,
    ),
    rememberCut: (threads) =>
      sql`INSERT INTO settings (key, value) VALUES (${KEY}, ${JSON.stringify(Object.fromEntries(threads))})
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`.pipe(Effect.asVoid, Effect.orDie),
    room: Effect.gen(function* () {
      const size = yield* pragma("page_size");
      return {
        bytes: size * (yield* pragma("page_count")),
        free: size * (yield* pragma("freelist_count")),
      };
    }).pipe(Effect.orDie),
    giveBack: Effect.gen(function* () {
      yield* sql`INSERT INTO message_search (message_search) VALUES ('optimize')`;
      yield* sql.unsafe("VACUUM");
      yield* sql.unsafe("PRAGMA wal_checkpoint(TRUNCATE)");
    }).pipe(Effect.orDie),
  };
};
