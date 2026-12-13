import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SqlClient, type SqlError } from "../platform/unstable.ts";

/**
 * What someone decided about a pull request's merge, as `pr_merge_decisions` keeps it: `armed`,
 * `held` or `stopped` through `merge_when_ready` or `set_auto_merge`, `declined` on a card or by
 * the embedding app's policy, `dispatched` for a merge the app sent to GitHub, `uncertain` for an
 * approval that ended without anyone's answer, and `preexisting` for a pull request a thread held
 * when the table was made. The last two are weak: they never replace another kind.
 */
export const PrMergeDecisionKind = Schema.Literals([
  "armed",
  "held",
  "stopped",
  "declined",
  "dispatched",
  "uncertain",
  "preexisting",
]);
export type PrMergeDecisionKind = typeof PrMergeDecisionKind.Type;

/** One merge decision, to record. `actor` is a thread id, `user` or `host`; `owner` the thread whose binding it concerns. */
export interface PrMergeDecision {
  readonly repo: string;
  readonly number: number;
  readonly kind: PrMergeDecisionKind;
  readonly actor: string;
  readonly owner?: string | undefined;
}

/**
 * A merge decision that didn't commit: the store couldn't write it (busy past its timeout, a full
 * disk, a failed COMMIT), so nothing of that transaction was kept.
 */
export class MergeDecisionUnrecorded extends Data.TaggedError("MergeDecisionUnrecorded")<{
  readonly message: string;
}> {}

/** The unrecorded decision for a store write that failed with `error`. */
export const unrecordedFrom = (error: SqlError): MergeDecisionUnrecorded =>
  new MergeDecisionUnrecorded({
    message: `Gram couldn't record the merge decision (${error.reason.cause instanceof Error ? error.reason.cause.message : error.message}), so nothing of it was kept.`,
  });

/** A decision as stored, with when it was last written. */
export interface StoredPrMergeDecision extends PrMergeDecision {
  readonly at: number;
}

const NOW_MS = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

const isGitHubOwnerSlashName = (
  value: string,
) => `(typeof(${value}) = 'text' AND ${value} GLOB '?*/?*'
  AND ${value} NOT GLOB '*/*/*' AND ${value} NOT GLOB '*[^A-Za-z0-9._/-]*'
  AND substr(${value}, 1, instr(${value}, '/') - 1) NOT GLOB '*[^A-Za-z0-9-]*')`;

/**
 * Migration 0025: the table, and a row for every pull request the store already holds an intent or
 * binding on, from live, archived and closed threads, merge fences and freezes. What it can't read
 * leaves a store-wide `uncertain` mark naming where, never a guess. Nothing in it is ever deleted.
 */
export const prMergeDecisions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE pr_merge_decisions (
    repo TEXT NOT NULL COLLATE NOCASE,
    number INTEGER NOT NULL,
    kind TEXT NOT NULL,
    actor TEXT,
    owner TEXT,
    authorization TEXT,
    at INTEGER NOT NULL,
    PRIMARY KEY (repo, number)
  ) WITHOUT ROWID`;
  yield* sql`CREATE TABLE pr_merge_decision_marks (
    key TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    detail TEXT
  )`;
  yield* sql.unsafe(`CREATE TEMP TABLE pr_docs AS
    SELECT source, id, data FROM (
      SELECT 'thread' AS source, id, data FROM threads
      UNION ALL SELECT 'closed', thread_id, data FROM closed_threads
      UNION ALL SELECT 'fence', key, data FROM merge_fences
      UNION ALL SELECT 'freeze', key, data FROM merge_freezes
    ) WHERE (CASE WHEN json_valid(data) THEN json_type(data) END) = 'object'`);
  yield* sql.unsafe(`CREATE TEMP TABLE pr_refs AS
    WITH spots(source, id, data, path, repo_path, kind) AS (
      SELECT source, id, data, '$.boundPr', '$.boundPr.repo', 'binding' FROM pr_docs
        WHERE source IN ('thread', 'closed') AND json_type(data, '$.boundPr') IS NOT NULL
      UNION ALL
      SELECT d.source, d.id, d.data, e.fullkey, e.fullkey || '.repo', 'binding'
        FROM pr_docs AS d, json_each(d.data, '$.extraPrs') AS e
        WHERE d.source IN ('thread', 'closed') AND json_type(d.data, '$.extraPrs') = 'array'
      UNION ALL
      SELECT source, id, data, '$.pending.pr', '$.pending.pr.repo', 'pending' FROM pr_docs
        WHERE source = 'fence' AND json_type(data, '$.pending') IS NOT NULL
      UNION ALL
      SELECT d.source, d.id, d.data, e.fullkey, '$.repo', 'disarmed'
        FROM pr_docs AS d, json_each(d.data, '$.disarmed') AS e
        WHERE d.source = 'freeze' AND json_type(d.data, '$.disarmed') = 'array'
    ),
    ids AS (
      SELECT source, id, data, path, kind,
        CASE WHEN json_type(data, repo_path) = 'text' THEN json_extract(data, repo_path) END AS repo,
        CASE WHEN json_type(data, path || '.number') = 'integer'
          THEN json_extract(data, path || '.number') END AS number
      FROM spots
    )
    SELECT source || ':' || id AS place, repo, number,
      CASE WHEN ${isGitHubOwnerSlashName("repo")} AND number > 0 THEN 1 ELSE 0 END AS identified,
      CASE WHEN json_type(data, path) = 'object' AND CASE kind
        WHEN 'binding' THEN json_type(data, path || '.monitor') IN ('true', 'false')
          AND coalesce(json_type(data, path || '.mergeWhenReady'), 'object') = 'object'
        WHEN 'pending' THEN json_type(data, '$.pending') = 'object'
          AND json_type(data, '$.pending.threadId') = 'text'
          AND json_type(data, '$.pending.head') = 'text'
          AND json_type(data, '$.pending.at') IN ('integer', 'real')
        ELSE json_type(data, path || '.method') = 'text' END
      THEN 1 ELSE 0 END AS shaped
    FROM ids`);
  yield* sql.unsafe(`INSERT OR IGNORE INTO pr_merge_decisions (repo, number, kind, at)
    SELECT repo, number, 'preexisting', ${NOW_MS} FROM pr_refs WHERE identified = 1`);
  yield* sql.unsafe(`INSERT INTO pr_merge_decision_marks (key, at, detail)
    SELECT 'uncertain', ${NOW_MS}, json_group_array(DISTINCT place) FROM (
      SELECT place FROM pr_refs WHERE identified = 0 OR shaped = 0
      UNION ALL SELECT 'thread:' || id FROM threads
        WHERE id NOT IN (SELECT id FROM pr_docs WHERE source = 'thread')
      UNION ALL SELECT 'closed:' || thread_id FROM closed_threads
        WHERE thread_id NOT IN (SELECT id FROM pr_docs WHERE source = 'closed')
      UNION ALL SELECT 'fence:' || key FROM merge_fences
        WHERE key NOT IN (SELECT id FROM pr_docs WHERE source = 'fence')
      UNION ALL SELECT 'freeze:' || key FROM merge_freezes
        WHERE key NOT IN (SELECT id FROM pr_docs WHERE source = 'freeze')
      UNION ALL SELECT source || ':' || id FROM pr_docs WHERE CASE source
        WHEN 'fence' THEN json_type(data, '$.key') IS NOT 'text'
          OR json_type(data, '$.moved') IS NOT 'array'
        WHEN 'freeze' THEN NOT coalesce(${isGitHubOwnerSlashName("json_extract(data, '$.repo')")}, 0)
          OR json_type(data, '$.repo') IS NOT 'text'
          OR json_type(data, '$.branch') IS NOT 'text'
          OR coalesce(json_type(data, '$.disarmed'), 'array') != 'array'
        ELSE json_type(data, '$.id') IS NOT 'text'
          OR coalesce(json_type(data, '$.extraPrs'), 'array') != 'array' END
    )`);
  yield* sql`DELETE FROM pr_merge_decision_marks WHERE key = 'uncertain' AND detail = '[]'`;
  yield* sql.unsafe(`INSERT INTO pr_merge_decision_marks (key, at) VALUES ('since', ${NOW_MS})`);
  yield* sql`DROP TABLE pr_refs`;
  yield* sql`DROP TABLE pr_docs`;
});

/**
 * Records `decision` on its pull request. A strong kind replaces what was there; `preexisting` and
 * `uncertain` only fill an empty row. The row itself is never removed.
 */
export const writePrMergeDecision = (
  sql: SqlClient.SqlClient,
  decision: PrMergeDecision,
  at: number,
) =>
  sql`INSERT INTO pr_merge_decisions (repo, number, kind, actor, owner, at)
    VALUES (${decision.repo}, ${decision.number}, ${decision.kind}, ${decision.actor},
      ${decision.owner ?? null}, ${at})
    ON CONFLICT (repo, number) DO UPDATE SET kind = excluded.kind, actor = excluded.actor,
      owner = excluded.owner, authorization = NULL, at = excluded.at
    WHERE excluded.kind NOT IN ('preexisting', 'uncertain')`.pipe(Effect.asVoid);

/** The decision recorded on `pr`, if any. */
export const readPrMergeDecision = (
  sql: SqlClient.SqlClient,
  pr: { readonly repo: string; readonly number: number },
) =>
  sql<{
    repo: string;
    number: number;
    kind: PrMergeDecisionKind;
    actor: string | null;
    owner: string | null;
    at: number;
  }>`SELECT repo, number, kind, actor, owner, at FROM pr_merge_decisions
    WHERE repo = ${pr.repo} AND number = ${pr.number}`.pipe(
    Effect.map(([row]): StoredPrMergeDecision | undefined =>
      row === undefined
        ? undefined
        : {
            repo: row.repo,
            number: row.number,
            kind: row.kind,
            actor: row.actor ?? "",
            ...(row.owner === null ? {} : { owner: row.owner }),
            at: row.at,
          },
    ),
  );
