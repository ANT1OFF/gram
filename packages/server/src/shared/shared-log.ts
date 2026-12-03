import {
  effectiveCheckout,
  HostId,
  hostOf,
  isLocalHost,
  type Thread,
  ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { SqlClient, SqlError } from "../platform/unstable.ts";

/**
 * Which agent tool made a change, when one did: `rm` and `archive` delete, `restore` writes an
 * earlier version back. A change the sync or a listing found has none.
 */
export type SharedCause = "rm" | "archive" | "restore";

const isCause = (value: string | null): value is SharedCause =>
  value === "rm" || value === "archive" || value === "restore";

/** One change in a workspace's shared folder, as the control plane's log keeps it. */
export interface SharedVersion {
  /** The workspace's own count of changes: version `seq` of the folder. */
  readonly seq: number;
  readonly path: string;
  /** The body's hash in the store; absent for a delete. */
  readonly sha256: string | undefined;
  readonly size: number;
  /** When the control plane recorded it, in epoch milliseconds. */
  readonly at: number;
  /** The machine it came from; absent for the control plane's own copy. */
  readonly hostId: HostId | undefined;
  /** The thread that wrote it, when exactly one thread of the workspace was on that machine. */
  readonly threadId: ThreadId | undefined;
  /** Both sides had changed the file: this entry is the loser or the winner, the loser first. */
  readonly conflict: boolean;
  /** A machine's delete was refused: this is the file it was given back. */
  readonly refused: boolean;
  /** Whether the store holds the body: never for a delete, and not for a version it couldn't keep. */
  readonly kept: boolean;
  /** The tool that made the change; absent for one the sync or a listing found. */
  readonly cause?: SharedCause;
}

/**
 * The thread a change on `hostId` (absent for the control plane's own machine) is put down to: the
 * workspace's one unfinished thread there, or none when there are several or none.
 */
export const soleThreadOf = (
  threads: ReadonlyArray<Thread>,
  hostId: HostId | undefined,
  workspaceId: WorkspaceId,
): ThreadId | undefined => {
  const there = threads.filter((thread) => {
    if (thread.workspaceId !== workspaceId || thread.role === "dream") return false;
    if (thread.completedAt !== undefined) return false;
    const checkout = effectiveCheckout(thread);
    return hostId === undefined
      ? isLocalHost(checkout)
      : !isLocalHost(checkout) && hostOf(checkout) === hostId;
  });
  return there.length === 1 ? there[0]!.id : undefined;
};

/** How many of a path's earlier versions a tool's delete names for a round. */
export const SHARED_EARLIER_NAMED = 20;

/** What a tool's delete (`shared_rm`, `shared_archive`) took out of one path. */
export interface SharedToolDelete {
  /** The version it removed: the hash of the last entry with a body before it. */
  readonly removed: string;
  /**
   * The path's versions before that one whose bodies the store holds, the latest
   * `SHARED_EARLIER_NAMED` of them: a copy of one of these is an old copy, and deleting it
   * loses nothing.
   */
  readonly earlier: ReadonlyArray<string>;
}

/** A change to log: everything but its number, which the log gives it. */
export type SharedChange = Omit<SharedVersion, "seq">;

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

/** The `shared_log` table's queries. */
export interface SharedLog {
  /**
   * Logs `change` as the workspace's next version and answers its number, or `undefined` when the
   * workspace is gone: nothing is logged for a removed workspace.
   */
  readonly append: (
    workspaceId: WorkspaceId,
    change: SharedChange,
  ) => Effect.Effect<number | undefined, SqlError>;
  /** Marks every entry of `sha256` as kept, once its body is in the store. */
  readonly kept: (workspaceId: WorkspaceId, sha256: string) => Effect.Effect<void, SqlError>;
  /**
   * The hashes no path's latest entry names, kept or not, each with when it was last replaced,
   * oldest first: the bodies the store may drop. A body an archive replaced counts as replaced
   * `archivedLonger` later, so it is kept that much longer and dropped for room after the others.
   */
  readonly earlier: (
    workspaceId: WorkspaceId,
    archivedLonger?: number,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly sha256: string; readonly replaced: number }>,
    SqlError
  >;
  /** Marks every entry of each of `sha256s` as not kept, once the store is to drop its body. */
  readonly dropped: (
    workspaceId: WorkspaceId,
    sha256s: ReadonlyArray<string>,
  ) => Effect.Effect<void, SqlError>;
  /** The hashes with an entry marked kept. */
  readonly claimed: (workspaceId: WorkspaceId) => Effect.Effect<ReadonlyArray<string>, SqlError>;
  /** Each path's latest entry, deletes included. */
  readonly latest: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<Map<string, SharedVersion>, SqlError>;
  /** The workspace's latest version; 0 before any. */
  readonly last: (workspaceId: WorkspaceId) => Effect.Effect<number, SqlError>;
  /** For each path whose latest entry is a tool's delete (`rm`, `archive`), what it removed. */
  readonly tombstones: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<Map<string, SharedToolDelete>, SqlError>;
  /** Each path's latest entry that has a body: what a delete or an archive last replaced. */
  readonly lastBodies: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<Map<string, SharedVersion>, SqlError>;
  /** How many entries with a body each of `paths` has. */
  readonly versionCounts: (
    workspaceId: WorkspaceId,
    paths: ReadonlyArray<string>,
  ) => Effect.Effect<Map<string, number>, SqlError>;
  /** A path's entries, newest first, `limit` of them from `offset`, and how many it has in all. */
  readonly historyPage: (
    workspaceId: WorkspaceId,
    path: string,
    offset: number,
    limit: number,
  ) => Effect.Effect<
    { readonly entries: ReadonlyArray<SharedVersion>; readonly total: number },
    SqlError
  >;
  /** Records that a tool read `path` at `at`. */
  readonly read: (
    workspaceId: WorkspaceId,
    path: string,
    at: number,
  ) => Effect.Effect<void, SqlError>;
  /** When a tool last read each path it has read. */
  readonly reads: (workspaceId: WorkspaceId) => Effect.Effect<Map<string, number>, SqlError>;
  /** A path's entries, oldest first. */
  readonly history: (
    workspaceId: WorkspaceId,
    path: string,
  ) => Effect.Effect<ReadonlyArray<SharedVersion>, SqlError>;
  /** Whether the workspace is still there to log for. */
  readonly alive: (workspaceId: WorkspaceId) => Effect.Effect<boolean, SqlError>;
}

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
  alive: (workspaceId) =>
    sql<{ one: number }>`SELECT 1 AS one FROM workspaces WHERE id = ${workspaceId}`.pipe(
      Effect.map((rows) => rows.length > 0),
    ),
});
