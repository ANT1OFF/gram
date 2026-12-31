import { HostId, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { SqlClient } from "../platform/unstable.ts";
import {
  isCause,
  SHARED_EARLIER_NAMED,
  type SharedLog,
  type SharedVersion,
} from "../shared/shared-log.ts";
import { durableCommit } from "./durable-commit.ts";

interface Row {
  readonly seq: number;
  readonly path: string;
  readonly sha256: string | null;
  readonly size: number;
  readonly at: number;
  readonly host_id: string | null;
  readonly thread_id: string | null;
  readonly conflict: number;
  readonly refused: number;
  readonly kept: number;
  readonly cause: string | null;
}

const versionOf = (row: Row): SharedVersion => ({
  seq: Number(row.seq),
  path: row.path,
  sha256: row.sha256 ?? undefined,
  size: Number(row.size),
  at: Number(row.at),
  hostId: row.host_id === null ? undefined : HostId.make(row.host_id),
  threadId: row.thread_id === null ? undefined : ThreadId.make(row.thread_id),
  conflict: Number(row.conflict) !== 0,
  refused: Number(row.refused) !== 0,
  kept: Number(row.kept) !== 0,
  ...(isCause(row.cause) ? { cause: row.cause } : {}),
});

/** The `shared_log` and `shared_reads` tables. */
export const sharedLog = (sql: SqlClient.SqlClient): SharedLog => ({
  append: (workspaceId, change) =>
    sql<{ seq: number }>`INSERT INTO shared_log
        (workspace_id, seq, path, sha256, size, at, host_id, thread_id, conflict, refused, kept,
          cause)
      SELECT ${workspaceId}, next, ${change.path}, ${change.sha256 ?? null}, ${change.size},
        ${change.at}, ${change.hostId ?? null}, ${change.threadId ?? null},
        ${change.conflict ? 1 : 0}, ${change.refused ? 1 : 0}, ${change.kept ? 1 : 0},
        ${change.cause ?? null}
      FROM (SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM shared_log
        WHERE workspace_id = ${workspaceId})
      WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ${workspaceId})
      RETURNING seq`.pipe(Effect.map(([row]) => (row === undefined ? undefined : Number(row.seq)))),
  kept: (workspaceId, sha256) =>
    sql`UPDATE shared_log SET kept = 1
      WHERE workspace_id = ${workspaceId} AND sha256 = ${sha256} AND kept = 0`.pipe(Effect.asVoid),
  earlier: (workspaceId, archivedLonger = 0) =>
    sql<{ sha256: string; replaced: number }>`SELECT sha256,
        MAX(replaced + CASE WHEN by = 'archive' THEN ${archivedLonger} ELSE 0 END) AS replaced
      FROM (SELECT sha256, LEAD(at) OVER (PARTITION BY path ORDER BY seq) AS replaced,
          LEAD(cause) OVER (PARTITION BY path ORDER BY seq) AS by
        FROM shared_log WHERE workspace_id = ${workspaceId})
      WHERE sha256 IS NOT NULL
      GROUP BY sha256
      HAVING COUNT(replaced) = COUNT(*)
      ORDER BY 2, sha256`.pipe(
      Effect.map((rows) =>
        rows.map((row) => ({ sha256: row.sha256, replaced: Number(row.replaced) })),
      ),
    ),
  dropped: (workspaceId, sha256s) =>
    sql`UPDATE shared_log SET kept = 0
      WHERE workspace_id = ${workspaceId} AND kept = 1
        AND sha256 IN (SELECT value FROM json_each(${JSON.stringify(sha256s)}))`.pipe(
      Effect.asVoid,
    ),
  claimed: (workspaceId) =>
    sql<{ sha256: string }>`SELECT DISTINCT sha256 FROM shared_log
      WHERE workspace_id = ${workspaceId} AND kept = 1 AND sha256 IS NOT NULL`.pipe(
      Effect.map((rows) => rows.map((row) => row.sha256)),
    ),
  latest: (workspaceId) =>
    sql<Row>`SELECT MAX(seq) AS seq, path, sha256, size, at, host_id, thread_id, conflict, refused,
        kept, cause
      FROM shared_log WHERE workspace_id = ${workspaceId} GROUP BY path`.pipe(
      Effect.map((rows) => new Map(rows.map((row) => [row.path, versionOf(row)]))),
    ),
  tombstones: (workspaceId) =>
    sql<{
      path: string;
      sha256: string | null;
      earlier: string;
    }>`SELECT stone.path, (SELECT body.sha256 FROM shared_log
          AS body WHERE body.workspace_id = ${workspaceId} AND body.path = stone.path
          AND body.seq < stone.seq AND body.sha256 IS NOT NULL ORDER BY body.seq DESC LIMIT 1)
          AS sha256,
        (SELECT json_group_array(sha256) FROM (SELECT old.sha256 FROM shared_log AS old
          WHERE old.workspace_id = ${workspaceId} AND old.path = stone.path
            AND old.seq < stone.seq AND old.sha256 IS NOT NULL AND old.kept = 1
          GROUP BY old.sha256 ORDER BY MAX(old.seq) DESC LIMIT ${SHARED_EARLIER_NAMED + 1}))
          AS earlier
      FROM shared_log AS stone
        JOIN (SELECT path, MAX(seq) AS seq FROM shared_log WHERE workspace_id = ${workspaceId}
          GROUP BY path) AS last ON last.path = stone.path AND last.seq = stone.seq
      WHERE stone.workspace_id = ${workspaceId} AND stone.sha256 IS NULL
        AND stone.cause IN ('rm', 'archive')`.pipe(
      Effect.map(
        (rows) =>
          new Map(
            rows.flatMap((row) => {
              const removed = row.sha256;
              if (removed === null) return [];
              const kept: unknown = JSON.parse(row.earlier);
              const earlier = (Array.isArray(kept) ? kept : []).filter(
                (sha256): sha256 is string => typeof sha256 === "string" && sha256 !== removed,
              );
              return [[row.path, { removed, earlier }] as const];
            }),
          ),
      ),
    ),
  lastBodies: (workspaceId) =>
    sql<Row>`SELECT MAX(seq) AS seq, path, sha256, size, at, host_id, thread_id, conflict, refused,
        kept, cause
      FROM shared_log WHERE workspace_id = ${workspaceId} AND sha256 IS NOT NULL
      GROUP BY path`.pipe(
      Effect.map((rows) => new Map(rows.map((row) => [row.path, versionOf(row)]))),
    ),
  versionCounts: (workspaceId, paths) =>
    sql<{ path: string; versions: number }>`SELECT path, COUNT(sha256) AS versions
      FROM shared_log WHERE workspace_id = ${workspaceId}
        AND path IN (SELECT value FROM json_each(${JSON.stringify(paths)}))
      GROUP BY path`.pipe(
      Effect.map((rows) => new Map(rows.map((row) => [row.path, Number(row.versions)]))),
    ),
  historyPage: (workspaceId, path, offset, limit) =>
    Effect.all([
      sql<Row>`SELECT seq, path, sha256, size, at, host_id, thread_id, conflict, refused, kept,
          cause
        FROM shared_log WHERE workspace_id = ${workspaceId} AND path = ${path}
        ORDER BY seq DESC LIMIT ${limit} OFFSET ${offset}`,
      sql<{ total: number }>`SELECT COUNT(*) AS total FROM shared_log
        WHERE workspace_id = ${workspaceId} AND path = ${path}`,
    ]).pipe(
      Effect.map(([rows, [count]]) => ({
        entries: rows.map(versionOf),
        total: Number(count?.total ?? 0),
      })),
    ),
  read: (workspaceId, path, at) =>
    sql`INSERT INTO shared_reads (workspace_id, path, at)
      SELECT ${workspaceId}, ${path}, ${at}
      WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ${workspaceId})
      ON CONFLICT (workspace_id, path) DO UPDATE SET at = MAX(at, excluded.at)`.pipe(Effect.asVoid),
  reads: (workspaceId) =>
    sql<{ path: string; at: number }>`SELECT path, at FROM shared_reads
      WHERE workspace_id = ${workspaceId}`.pipe(
      Effect.map((rows) => new Map(rows.map((row) => [row.path, Number(row.at)]))),
    ),
  last: (workspaceId) =>
    sql<{ seq: number | null }>`SELECT MAX(seq) AS seq FROM shared_log
      WHERE workspace_id = ${workspaceId}`.pipe(Effect.map(([row]) => Number(row?.seq ?? 0))),
  history: (workspaceId, path) =>
    sql<Row>`SELECT seq, path, sha256, size, at, host_id, thread_id, conflict, refused, kept, cause
      FROM shared_log WHERE workspace_id = ${workspaceId} AND path = ${path}
      ORDER BY seq`.pipe(Effect.map((rows) => rows.map(versionOf))),
  workspaces: sql<{ id: string }>`SELECT DISTINCT workspace_id AS id FROM shared_log`.pipe(
    Effect.map((rows) => rows.map((row) => WorkspaceId.make(row.id))),
  ),
  unlogged: sql<{ id: string }>`SELECT id FROM workspaces
    WHERE NOT EXISTS (SELECT 1 FROM shared_log WHERE workspace_id = workspaces.id)`.pipe(
    Effect.map((rows) => rows.map((row) => WorkspaceId.make(row.id))),
  ),
  after: (workspaceId, seq, limit) =>
    sql<Row>`SELECT seq, path, sha256, size, at, host_id, thread_id, conflict, refused, kept, cause
      FROM shared_log WHERE workspace_id = ${workspaceId} AND seq > ${seq}
      ORDER BY seq LIMIT ${limit}`.pipe(Effect.map((rows) => rows.map(versionOf))),
  keptBodies: (workspaceId) =>
    sql<{ sha256: string; size: number }>`SELECT entry.sha256, MAX(entry.size) AS size
      FROM shared_log AS entry JOIN (SELECT path, MAX(seq) AS seq FROM shared_log
          WHERE workspace_id = ${workspaceId} GROUP BY path) AS last ON last.path = entry.path
      WHERE entry.workspace_id = ${workspaceId} AND entry.kept = 1 AND entry.sha256 IS NOT NULL
      GROUP BY entry.sha256
      ORDER BY MAX(entry.seq = last.seq) DESC, MAX(entry.seq) DESC`.pipe(
      Effect.map((rows) => rows.map((row) => ({ sha256: row.sha256, size: Number(row.size) }))),
    ),
  mark: (workspaceId) =>
    sql<{ last: number | null; kept: number | null; which: number | null }>`SELECT
        MAX(seq) AS last, SUM(kept) AS kept, SUM(kept * seq) AS which
      FROM shared_log WHERE workspace_id = ${workspaceId}`.pipe(
      Effect.map(([row]) => `${row?.last}/${row?.kept}/${row?.which}`),
    ),
  bringBack: (workspaceId, after, versions) =>
    Effect.andThen(
      sql`DELETE FROM shared_log WHERE workspace_id = ${workspaceId} AND seq > ${after}`,
      Effect.forEach(
        versions,
        (version) =>
          sql`INSERT INTO shared_log
            (workspace_id, seq, path, sha256, size, at, host_id, thread_id, conflict, refused, kept,
              cause)
          VALUES (${workspaceId}, ${version.seq}, ${version.path}, ${version.sha256 ?? null},
            ${version.size}, ${version.at}, ${version.hostId ?? null}, ${version.threadId ?? null},
            ${version.conflict ? 1 : 0}, ${version.refused ? 1 : 0}, ${version.kept ? 1 : 0},
            ${version.cause ?? null})`,
        { discard: true },
      ),
    ),
  alive: (workspaceId) =>
    sql<{ one: number }>`SELECT 1 AS one FROM workspaces WHERE id = ${workspaceId}`.pipe(
      Effect.map((rows) => rows.length > 0),
    ),
  durably: (effect) => durableCommit(sql, effect),
});
