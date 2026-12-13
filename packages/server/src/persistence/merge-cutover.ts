import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";

/**
 * 0027 changes the SQL contract at the point where reading an intent without its grant would
 * amount to manual permission. Even statements prepared before cutover must fail on reuse.
 * Keep old cards for cut-at-boot. An unmatched card has no trusted PR identity.
 */
export const mergeWriterCutover = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE threads RENAME COLUMN data TO thread_json`;
  yield* sql`ALTER TABLE requests RENAME TO pending_requests`;
  yield* sql`ALTER TABLE merge_fences RENAME COLUMN data TO launch`;
  yield* sql`ALTER TABLE pr_merge_decisions RENAME COLUMN authorization TO grant_id`;
  yield* sql`ALTER TABLE pr_merge_requests RENAME COLUMN at TO reserved_at`;
  yield* sql`ALTER TABLE pr_merge_requests ADD COLUMN process_id INTEGER`;
  yield* sql`CREATE TABLE pr_merge_landed (
    repo TEXT NOT NULL COLLATE NOCASE, number INTEGER NOT NULL, PRIMARY KEY (repo, number)
  ) WITHOUT ROWID`;
  yield* sql`INSERT OR IGNORE INTO pr_merge_decision_marks (key, at, detail)
    SELECT 'uncertain', created_at, '["unresolved approval at upgrade"]' FROM pending_requests p
    WHERE NOT EXISTS (SELECT 1 FROM pr_merge_requests r
      WHERE r.thread_id = p.thread_id AND r.request_id = p.id) LIMIT 1`;
  yield* sql`INSERT OR IGNORE INTO pr_merge_decisions (repo, number, kind, actor, at)
    SELECT repo, number, 'uncertain', 'interrupted', reserved_at FROM pr_merge_requests`;
});

const gone = (pid: number) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
};

/** Boot recovery. An inconclusive process check leaves the exchange reserved. */
export const clearBootRequests = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const owners = yield* sql<{ process_id: number }>`SELECT DISTINCT process_id
      FROM pr_merge_requests WHERE process_id IS NOT NULL`;
    for (const { process_id } of owners)
      if (gone(process_id))
        yield* sql`UPDATE pr_merge_requests SET process_id = NULL WHERE process_id = ${process_id}`;
    yield* sql`INSERT INTO pr_merge_decisions (repo, number, kind, actor, at)
      SELECT repo, number, 'uncertain', 'interrupted', reserved_at
      FROM pr_merge_requests WHERE process_id IS NULL
      ON CONFLICT (repo, number) DO UPDATE SET kind = 'uncertain', actor = 'interrupted',
        grant_id = NULL WHERE kind NOT IN ('held', 'declined', 'stopped')`;
    yield* sql`DELETE FROM pr_merge_requests WHERE process_id IS NULL`;
    yield* sql`DELETE FROM pending_requests WHERE NOT EXISTS (SELECT 1 FROM pr_merge_requests r
      WHERE r.thread_id = pending_requests.thread_id AND r.request_id = pending_requests.id)`;
  });
