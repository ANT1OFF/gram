import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SqlClient } from "../platform/unstable.ts";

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

/** A decision as stored, with when it was last written. */
export interface StoredPrMergeDecision extends PrMergeDecision {
  readonly at: number;
}

const NOW_MS = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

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
  yield* sql.unsafe(`CREATE TEMP TABLE pr_refs AS
    WITH stored(source, id, data) AS (
      SELECT 'thread', id, data FROM threads
      UNION ALL SELECT 'closed', thread_id, data FROM closed_threads
    ),
    readable AS (SELECT * FROM stored WHERE json_valid(data)),
    refs(source, id, repo, number) AS (
      SELECT source, id, json_extract(data, '$.boundPr.repo'), json_extract(data, '$.boundPr.number')
        FROM readable WHERE json_type(data, '$.boundPr') = 'object'
      UNION ALL
      SELECT readable.source, readable.id, json_extract(each.value, '$.repo'),
          json_extract(each.value, '$.number')
        FROM readable, json_each(readable.data, '$.extraPrs') AS each
        WHERE json_type(readable.data, '$.extraPrs') = 'array'
      UNION ALL
      SELECT 'fence', key, json_extract(data, '$.pending.pr.repo'),
          json_extract(data, '$.pending.pr.number')
        FROM merge_fences WHERE json_valid(data) AND json_type(data, '$.pending') IS NOT NULL
      UNION ALL
      SELECT 'freeze', f.key, json_extract(f.data, '$.repo'), json_extract(each.value, '$.number')
        FROM merge_freezes AS f, json_each(f.data, '$.disarmed') AS each
        WHERE json_valid(f.data) AND json_type(f.data, '$.disarmed') = 'array'
    )
    SELECT source, id, repo, number,
      typeof(repo) = 'text' AND repo GLOB '?*/?*' AND repo NOT GLOB '*/*/*'
        AND instr(repo, ' ') = 0 AND instr(repo, char(9)) = 0 AND instr(repo, char(10)) = 0
        AND typeof(number) = 'integer' AND number > 0 AS valid
    FROM refs`);
  yield* sql.unsafe(`INSERT OR IGNORE INTO pr_merge_decisions (repo, number, kind, at)
    SELECT repo, number, 'preexisting', ${NOW_MS} FROM pr_refs WHERE valid`);
  yield* sql.unsafe(`INSERT INTO pr_merge_decision_marks (key, at, detail)
    SELECT 'uncertain', ${NOW_MS}, json_group_array(DISTINCT place) FROM (
      SELECT source || ':' || id AS place FROM pr_refs WHERE NOT valid
      UNION ALL SELECT 'thread:' || id FROM threads WHERE NOT json_valid(data)
        OR json_type(data, '$.boundPr') NOT IN ('object', 'null')
        OR json_type(data, '$.extraPrs') NOT IN ('array', 'null')
      UNION ALL SELECT 'closed:' || thread_id FROM closed_threads WHERE NOT json_valid(data)
        OR json_type(data, '$.boundPr') NOT IN ('object', 'null')
        OR json_type(data, '$.extraPrs') NOT IN ('array', 'null')
      UNION ALL SELECT 'thread:' || t.id FROM threads AS t, json_each(t.data, '$.extraPrs') AS each
        WHERE json_valid(t.data) AND json_type(t.data, '$.extraPrs') = 'array'
          AND each.type != 'object'
      UNION ALL SELECT 'closed:' || c.thread_id FROM closed_threads AS c,
          json_each(c.data, '$.extraPrs') AS each
        WHERE json_valid(c.data) AND json_type(c.data, '$.extraPrs') = 'array'
          AND each.type != 'object'
      UNION ALL SELECT 'fence:' || key FROM merge_fences WHERE NOT json_valid(data)
      UNION ALL SELECT 'freeze:' || key FROM merge_freezes WHERE NOT json_valid(data)
        OR json_type(data, '$.disarmed') NOT IN ('array', 'null')
    )`);
  yield* sql`DELETE FROM pr_merge_decision_marks WHERE key = 'uncertain' AND detail = '[]'`;
  yield* sql.unsafe(`INSERT INTO pr_merge_decision_marks (key, at) VALUES ('since', ${NOW_MS})`);
  yield* sql`DROP TABLE pr_refs`;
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
