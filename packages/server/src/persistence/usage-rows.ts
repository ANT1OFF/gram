import * as Effect from "effect/Effect";
import { SqlClient, type SqlError } from "../platform/unstable.ts";
import type { UsageRecord } from "../usage/aggregate.ts";
import type { BreakdownThread } from "../usage/breakdown.ts";
import {
  USAGE_INLINE_BYTES,
  USAGE_MESSAGE_BYTES,
  USAGE_MESSAGE_LIMIT,
  USAGE_MODEL_BYTES,
  USAGE_PAYLOAD_BYTES,
  USAGE_SNAPSHOT_BYTES,
  USAGE_TURN_LIMIT,
  type UsageRows,
  type UsageTurnRow,
} from "../usage/query.ts";
import { loadThreads, namingThreads, threadsStillLate } from "./late-loading.ts";
import { readOffLoop } from "./read-worker.ts";

const TITLE_CHARS = 200;

const records = (from: number, to: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    if (threadsStillLate(sql).length > 0) {
      const own = yield* sql<{ id: string }>`SELECT thread_id AS id FROM turns
          WHERE started_at >= ${from} AND started_at < ${to}
        UNION SELECT thread_id FROM closed_turns
          WHERE started_at >= ${from} AND started_at < ${to}`;
      yield* loadThreads(
        sql,
        own.map(({ id }) => id),
      );
    }
    const statement = sql<UsageTurnRow>`
    WITH period AS MATERIALIZED (
      SELECT id, thread_id, started_at, ended_at, reason,
        CASE WHEN length(CAST(usage AS BLOB)) <= ${USAGE_SNAPSHOT_BYTES} THEN usage END AS usage,
        COALESCE(length(CAST(usage AS BLOB)), 0) AS usage_bytes, 0 AS closed FROM turns
        WHERE started_at >= ${from} AND started_at < ${to}
      UNION ALL
      SELECT id, thread_id, started_at, ended_at, reason,
        CASE WHEN length(CAST(usage AS BLOB)) <= ${USAGE_SNAPSHOT_BYTES} THEN usage END,
        COALESCE(length(CAST(usage AS BLOB)), 0), 1 AS closed FROM closed_turns
        WHERE started_at >= ${from} AND started_at < ${to}
      LIMIT ${USAGE_TURN_LIMIT + 1}
    ), period_budget AS MATERIALIZED (
      SELECT COUNT(*) AS turns, COALESCE(SUM(usage_bytes), 0) AS usage_bytes,
        COALESCE(MAX(usage_bytes), 0) AS max_usage_bytes FROM period
    ), admitted_turns AS NOT MATERIALIZED (
      SELECT id, thread_id, closed FROM period WHERE (SELECT turns <= ${USAGE_TURN_LIMIT}
        AND max_usage_bytes <= ${USAGE_SNAPSHOT_BYTES}
        AND usage_bytes <= ${USAGE_PAYLOAD_BYTES} FROM period_budget)
    ), linked_messages AS MATERIALIZED (
      SELECT p.id, p.closed, m.rowid AS message_rowid,
        COALESCE(octet_length(m.usage_metadata), 0) AS message_bytes,
        m.role = 'assistant' AS assistant,
        CASE WHEN m.role = 'assistant' AND octet_length(m.usage_metadata) <= ${USAGE_INLINE_BYTES}
          THEN m.usage_metadata END AS inline_metadata
      FROM admitted_turns p CROSS JOIN messages m INDEXED BY messages_turn
        ON p.closed = 0 AND m.thread_id = p.thread_id AND m.turn_id = p.id
      UNION ALL
      SELECT p.id, p.closed, m.rowid, COALESCE(octet_length(m.usage_metadata), 0),
        m.role = 'assistant',
        CASE WHEN m.role = 'assistant' AND octet_length(m.usage_metadata) <= ${USAGE_INLINE_BYTES}
          THEN m.usage_metadata END
      FROM admitted_turns p CROSS JOIN closed_messages m INDEXED BY closed_messages_turn
        ON p.closed = 1 AND m.thread_id = p.thread_id AND m.turn_id = p.id
      LIMIT ${USAGE_MESSAGE_LIMIT + 1}
    ), message_budget AS MATERIALIZED (
      SELECT COUNT(*) AS messages, COALESCE(SUM(message_bytes), 0) AS message_bytes,
        COALESCE(MAX(message_bytes), 0) AS max_message_bytes FROM linked_messages
    ), admission AS MATERIALIZED (
      SELECT usage_bytes + message_bytes AS selected_bytes, messages > ${USAGE_MESSAGE_LIMIT} AS message_limit_exceeded,
        max_usage_bytes > ${USAGE_SNAPSHOT_BYTES}
          OR max_message_bytes > ${USAGE_MESSAGE_BYTES}
          OR usage_bytes + message_bytes > ${USAGE_PAYLOAD_BYTES} AS payload_limit_exceeded
      FROM period_budget CROSS JOIN message_budget
    ), admitted_messages AS MATERIALIZED (
      SELECT id, closed, CASE WHEN message_bytes <= ${USAGE_INLINE_BYTES} THEN inline_metadata
        WHEN closed = 0 THEN (SELECT usage_metadata FROM messages WHERE rowid = message_rowid)
        ELSE (SELECT usage_metadata FROM closed_messages WHERE rowid = message_rowid)
        END AS message
      FROM linked_messages WHERE assistant AND (SELECT NOT message_limit_exceeded
        AND NOT payload_limit_exceeded FROM admission)
    ), parsed AS MATERIALIZED (
      SELECT id, closed, CASE WHEN json_valid(message) THEN jsonb(message) ELSE jsonb('{}') END AS message
      FROM admitted_messages
    ), metadata AS MATERIALIZED (
      SELECT bounded.id, bounded.closed,
        json_extract(bounded.message, '$.metadata.agent') AS agent,
        CASE WHEN json_type(bounded.message, '$.metadata.model') = 'text' THEN NULLIF(json_extract(bounded.message, '$.metadata.model'), '') END AS model,
        CASE WHEN json_type(bounded.message, '$.metadata.agentSessionId') = 'text' THEN NULLIF(json_extract(bounded.message, '$.metadata.agentSessionId'), '') END AS source_session,
        CASE WHEN json_type(bounded.message, '$.metadata.agentMessageIds') = 'array' THEN json_extract(bounded.message, '$.metadata.agentMessageIds') END AS native_ids,
        COALESCE(json_extract(bounded.message, '$.metadata.modelConflict'), 0) != 0 AS model_conflict
      FROM parsed bounded
      WHERE json_extract(bounded.message, '$.metadata.parentToolUseId') IS NULL
    ), model_budget AS MATERIALIZED (
      SELECT COALESCE(MAX(length(CAST(model AS BLOB))), 0) > ${USAGE_MODEL_BYTES}
        AS model_limit_exceeded FROM metadata
    ), attribution AS (
      SELECT id, closed,
        CASE WHEN MIN(agent) = MAX(agent) AND COUNT(agent) = COUNT(*) THEN MAX(agent) END AS agent,
        CASE WHEN MIN(model) = MAX(model) AND COUNT(model) = COUNT(*) THEN MAX(model) END AS model,
        CASE WHEN MIN(model) = MAX(model) THEN MAX(model) END AS model_witness,
        CASE WHEN MIN(source_session) = MAX(source_session) AND COUNT(source_session) = COUNT(*) THEN MAX(source_session) END AS source_session,
        CASE WHEN COUNT(native_ids) = COUNT(*) THEN group_concat(native_ids, char(10)) END AS native_ids,
        MIN(model) IS NOT MAX(model) OR MAX(model_conflict) != 0 AS model_conflict
      FROM metadata WHERE NOT (SELECT model_limit_exceeded FROM model_budget)
      GROUP BY id, closed
    )
    SELECT p.id, p.thread_id, p.started_at, p.ended_at, p.reason,
      CASE WHEN NOT message_limit_exceeded AND NOT payload_limit_exceeded
        AND NOT model_limit_exceeded THEN p.usage END AS usage, a.agent, a.model, a.source_session, a.native_ids, a.model_conflict, a.model_witness,
      message_limit_exceeded, payload_limit_exceeded, model_limit_exceeded, selected_bytes
    FROM period p CROSS JOIN admission CROSS JOIN model_budget
      LEFT JOIN attribution a ON a.id = p.id AND a.closed = p.closed`;
    const turns = yield* readOffLoop<Effect.Success<typeof statement>[number]>(
      ...statement.compile(),
    ).pipe(namingThreads);
    const besideTurns = sql<UsageRecord & { readonly bytes: number }>`
      SELECT id, thread_id, started_at, ended_at, reason,
        CASE WHEN length(CAST(usage AS BLOB)) <= ${USAGE_SNAPSHOT_BYTES} THEN usage END AS usage,
        COALESCE(length(CAST(usage AS BLOB)), 0) AS bytes, agent,
        CASE WHEN length(CAST(model AS BLOB)) <= ${USAGE_MODEL_BYTES} THEN model END AS model,
        source_session, native_ids, model_conflict
      FROM side_answers WHERE started_at >= ${from} AND started_at < ${to}
      LIMIT ${USAGE_TURN_LIMIT + 1}`;
    const answers = yield* readOffLoop<Effect.Success<typeof besideTurns>[number]>(
      ...besideTurns.compile(),
    );
    return { turns, answers };
  });

const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

const breakdownNames = (threadIds: readonly string[]) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ids = JSON.stringify(threadIds);
    const rows = yield* sql<{
      readonly id: string;
      readonly title: unknown;
      readonly workspace_id: unknown;
      readonly role: unknown;
    }>`
      WITH wanted AS MATERIALIZED (SELECT value AS id FROM json_each(${ids})),
      stored AS (
        SELECT t.id, t.thread_json AS data, 0 AS closed FROM threads t JOIN wanted w ON w.id = t.id
        UNION ALL
        SELECT c.thread_id, c.data, 1 FROM closed_threads c JOIN wanted w ON w.id = c.thread_id
      )
      SELECT id,
        substr(json_extract(CASE WHEN json_valid(data) THEN data ELSE '{}' END, '$.title'), 1, ${TITLE_CHARS}) AS title,
        json_extract(CASE WHEN json_valid(data) THEN data ELSE '{}' END, '$.workspaceId') AS workspace_id,
        json_extract(CASE WHEN json_valid(data) THEN data ELSE '{}' END, '$.role') AS role
      FROM stored ORDER BY closed`;
    const threads = new Map<string, BreakdownThread>();
    for (const row of rows) {
      if (threads.has(row.id)) continue;
      threads.set(row.id, {
        title: text(row.title),
        workspaceId: text(row.workspace_id),
        role: text(row.role),
      });
    }
    const workspaceRows = yield* sql<{ readonly id: string; readonly name: unknown }>`
      SELECT id,
        substr(json_extract(CASE WHEN json_valid(data) THEN data ELSE '{}' END, '$.workspace.name'), 1, ${TITLE_CHARS}) AS name
      FROM workspaces`;
    const workspaces = new Map(workspaceRows.map((row) => [row.id, text(row.name)]));
    return { threads, workspaces };
  });

export const usageRows: UsageRows<SqlError, SqlClient.SqlClient> = { records, breakdownNames };
