import type { ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { OutputRow, OutputRows } from "../outputs/workspace-outputs.ts";
import { SqlClient } from "../platform/unstable.ts";
import type { CreditRow, LimitHistoryRows, WindowRow } from "../usage/limit-history.ts";
import { helperRows } from "./helper-rows.ts";
import { oldOutputRows } from "./old-output-rows.ts";
import { captureReadWorker, withReadWorker } from "./read-worker.ts";
import { searchThreads, searchWorkspaceTranscripts } from "./search.ts";
import { type KeyedRecords, ServerRecords } from "./server-records.ts";
import { sharedLog } from "./shared-log-rows.ts";

const keyed = (
  sql: SqlClient.SqlClient,
  table: "local_checks" | "merge_freezes" | "usage_limits",
): KeyedRecords => ({
  all: Effect.orDie(sql<{ key: string; data: string }>`SELECT key, data FROM ${sql(table)}`),
  put: (key, data) =>
    sql`INSERT INTO ${sql(table)} (key, data) VALUES (${key}, ${data})
      ON CONFLICT(key) DO UPDATE SET data = excluded.data`.pipe(Effect.asVoid, Effect.orDie),
  remove: (key) =>
    sql`DELETE FROM ${sql(table)} WHERE key = ${key}`.pipe(Effect.asVoid, Effect.orDie),
});

const limitHistoryRows = (sql: SqlClient.SqlClient): LimitHistoryRows => ({
  latestWindow: (agent, window, bucket) =>
    sql<WindowRow>`SELECT agent, limit_window, bucket, window_id, utilization, peak, resets_at
      FROM usage_limit_history
      WHERE agent = ${agent} AND limit_window = ${window} AND bucket <= ${bucket}
      ORDER BY bucket DESC, window_id DESC LIMIT 1`.pipe(
      Effect.map(([row]) => row),
      Effect.orDie,
    ),
  latestCredit: (agent, bucket) =>
    sql<CreditRow>`SELECT agent, bucket, balance, spent, added FROM usage_credit_history
      WHERE agent = ${agent} AND bucket <= ${bucket} ORDER BY bucket DESC LIMIT 1`.pipe(
      Effect.map(([row]) => row),
      Effect.orDie,
    ),
  putWindow: (row) =>
    sql`INSERT INTO usage_limit_history
        (agent, limit_window, bucket, window_id, utilization, peak, resets_at)
      VALUES (${row.agent}, ${row.limit_window}, ${row.bucket}, ${row.window_id},
        ${row.utilization}, ${row.peak}, ${row.resets_at})
      ON CONFLICT(agent, limit_window, bucket, window_id) DO UPDATE SET
        utilization = excluded.utilization,
        peak = MAX(usage_limit_history.peak, excluded.peak),
        resets_at = excluded.resets_at`.pipe(Effect.asVoid, Effect.orDie),
  putCredit: (row) =>
    sql`INSERT INTO usage_credit_history (agent, bucket, balance, spent, added)
      VALUES (${row.agent}, ${row.bucket}, ${row.balance}, ${row.spent}, ${row.added})
      ON CONFLICT(agent, bucket) DO UPDATE SET
        balance = excluded.balance, spent = excluded.spent, added = excluded.added`.pipe(
      Effect.asVoid,
      Effect.orDie,
    ),
  prune: (oldest, newest) =>
    Effect.gen(function* () {
      yield* sql`DELETE FROM usage_limit_history WHERE bucket < ${oldest} OR bucket > ${newest}`;
      yield* sql`DELETE FROM usage_credit_history WHERE bucket < ${oldest} OR bucket > ${newest}`;
    }).pipe(Effect.orDie),
  between: (from, to) =>
    Effect.gen(function* () {
      const windows = yield* sql<WindowRow>`SELECT agent, limit_window, bucket, window_id,
          utilization, peak, resets_at
        FROM usage_limit_history WHERE bucket >= ${from} AND bucket <= ${to}
        ORDER BY agent, limit_window, bucket, window_id`;
      const credits = yield* sql<CreditRow>`SELECT agent, bucket, balance, spent, added
        FROM usage_credit_history
        WHERE bucket >= ${from} AND bucket <= ${to} ORDER BY agent, bucket`;
      const [oldest] = yield* sql<{ since: number | null }>`SELECT MIN(since) AS since FROM (
        SELECT MIN(bucket) AS since FROM usage_limit_history
        UNION ALL SELECT MIN(bucket) AS since FROM usage_credit_history)`;
      return { windows, credits, since: oldest?.since ?? undefined };
    }).pipe(Effect.orDie),
});

const outputRows = (sql: SqlClient.SqlClient): OutputRows => ({
  find: (threadId, path) =>
    sql<{ kind: string; source: string; size: number; mtime: number }>`SELECT kind, source,
        size, mtime FROM thread_outputs WHERE thread_id = ${threadId} AND path = ${path}`.pipe(
      Effect.map(([row]) => row),
      Effect.orDie,
    ),
  put: (threadId, output, at) =>
    sql`INSERT INTO thread_outputs (thread_id, path, kind, source, media_type, size, mtime, at)
      VALUES (${threadId}, ${output.path}, ${output.kind}, ${output.source}, ${output.mediaType},
        ${output.size}, ${output.mtime}, ${at})
      ON CONFLICT(thread_id, path) DO UPDATE SET kind = excluded.kind,
        source = excluded.source, media_type = excluded.media_type,
        size = excluded.size, mtime = excluded.mtime, at = excluded.at`.pipe(
      Effect.asVoid,
      Effect.orDie,
    ),
  page: (workspaceId, query) => {
    const kind = query.kind ?? null;
    const at = query.after?.at ?? null;
    const seq = query.after?.seq ?? null;
    return sql<OutputRow>`SELECT o.seq, o.thread_id, o.path, o.kind, o.source, o.media_type, o.size,
        o.at,
        json_extract(t.thread_json, '$.title') AS title,
        json_extract(t.thread_json, '$.role') AS role,
        json_extract(t.thread_json, '$.spawnedBy.feature') AS feature
      FROM thread_outputs o JOIN threads t ON t.id = o.thread_id
      WHERE json_valid(t.thread_json)
        AND json_extract(t.thread_json, '$.workspaceId') = ${workspaceId}
        AND coalesce(json_extract(t.thread_json, '$.role'), '') <> 'dream'
        AND (${kind} IS NULL OR o.kind = ${kind})
        AND (${at} IS NULL OR o.at < ${at} OR (o.at = ${at} AND o.seq < ${seq}))
      ORDER BY o.at DESC, o.seq DESC
      LIMIT ${query.limit}`.pipe(Effect.orDie);
  },
});

const ACCOUNT_KEY = "usage-account-hmac-v1";

/** `ServerRecords` in Gram's SQLite database, read on the read worker where there is one. */
export const sqliteRecords: Layer.Layer<ServerRecords, never, SqlClient.SqlClient> = Layer.effect(
  ServerRecords,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const reads = withReadWorker(yield* captureReadWorker);
    const onReads = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
      effect.pipe(Effect.provideService(SqlClient.SqlClient, sql), reads);
    return ServerRecords.of({
      checks: keyed(sql, "local_checks"),
      freezes: keyed(sql, "merge_freezes"),
      limits: keyed(sql, "usage_limits"),
      limitHistory: limitHistoryRows(sql),
      accountKey: (fresh) =>
        Effect.gen(function* () {
          yield* sql`INSERT INTO settings (key, value) VALUES (${ACCOUNT_KEY}, ${fresh})
            ON CONFLICT(key) DO NOTHING`;
          const [row] = yield* sql<{ value: string }>`SELECT value FROM settings
            WHERE key = ${ACCOUNT_KEY}`;
          return row?.value;
        }).pipe(
          Effect.catch(() =>
            Effect.die(new Error("Could not initialize account scope privacy state.")),
          ),
        ),
      sharedLog: sharedLog(sql),
      helper: helperRows(sql),
      outputs: outputRows(sql),
      oldOutputs: oldOutputRows(sql),
      search: {
        threads: (input) => onReads(searchThreads(input)),
        transcripts: (input) => onReads(searchWorkspaceTranscripts(input)),
      },
      withdrawals: {
        revision: sql<{ rev: number }>`SELECT rev FROM feed_revision WHERE id = 0`.pipe(
          Effect.map(([row]) => Number(row!.rev)),
          Effect.orDie,
        ),
        since: (revision) =>
          sql<{ worker: ThreadId; workspace: WorkspaceId; revision: number }>`
            SELECT worker, workspace, withdrawn_revision AS revision FROM pr_creations
            WHERE withdrawn_revision > ${revision} ORDER BY withdrawn_revision`,
      },
    });
  }),
);
