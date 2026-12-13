import type { ThreadId, WorkspaceId, WorkspaceState } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";

/**
 * A workspace write can come from a second process. Rotate the period and withdraw even a
 * consumed attempt in that same SQLite write. A Create PR call spanning off/on cannot use
 * its old period. Lowering autonomy alone pauses observation without ending the period.
 */
export const defaultPeriods = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE workspaces ADD COLUMN merge_period TEXT`;
  yield* sql`UPDATE workspaces SET merge_period=hex(randomblob(16))`;
  yield* sql`CREATE TRIGGER workspace_merge_period AFTER INSERT ON workspaces BEGIN
    UPDATE workspaces SET merge_period=hex(randomblob(16)) WHERE id=NEW.id;
  END`;
  yield* sql`CREATE TRIGGER workspace_merge_off AFTER UPDATE OF data ON workspaces
    WHEN json_extract(OLD.data,'$.charter.mergeDefault')='whenReady'
     AND json_extract(NEW.data,'$.charter.mergeDefault') IS NOT 'whenReady'
    BEGIN
      UPDATE workspaces SET merge_period=hex(randomblob(16)) WHERE id=NEW.id;
      UPDATE pr_creations SET default_attempt=NULL WHERE workspace=NEW.id AND default_attempt IS NOT NULL;
    END`;
  yield* sql`CREATE TRIGGER pr_default_withdraw AFTER UPDATE OF default_attempt ON pr_creations
    WHEN OLD.default_attempt IS NOT NULL AND NEW.default_attempt IS NULL
     AND EXISTS (SELECT 1 FROM pr_merge_decisions WHERE repo=OLD.repo AND number=OLD.number
       AND kind='defaultArmed' AND owner=OLD.worker AND grant_id IS NOT NULL)
    BEGIN
      UPDATE feed_revision SET rev=rev+1 WHERE id=0;
      UPDATE threads SET thread_json=json_set(
        json_remove(thread_json,'$.boundPr.mergeWhenReady','$.boundPr.mergeWaiting'),
        '$.revision',(SELECT rev FROM feed_revision WHERE id=0))
        WHERE id=OLD.worker AND json_extract(thread_json,'$.boundPr.number')=OLD.number
        AND json_extract(thread_json,'$.boundPr.repo')=OLD.repo COLLATE NOCASE
        AND json_extract(thread_json,'$.boundPr.mergeWhenReady.defaultAuthorization')=
          (SELECT grant_id FROM pr_merge_decisions WHERE repo=OLD.repo AND number=OLD.number);
      UPDATE pr_merge_decisions SET kind='uncertain',actor='settingOff',grant_id=NULL,
        at=CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
        WHERE repo=OLD.repo AND number=OLD.number
        AND kind='defaultArmed' AND owner=OLD.worker;
    END`;
  yield* sql`UPDATE pr_creations SET default_attempt=NULL WHERE default_attempt IS NOT NULL`;
});

export const activePeriod = (sql: SqlClient.SqlClient, id: WorkspaceId) =>
  sql<{ period: string | null }>`SELECT merge_period AS period FROM workspaces WHERE id=${id}
    AND json_extract(data,'$.charter.mergeDefault')='whenReady'
    AND json_extract(data,'$.charter.autonomy')='full'`.pipe(
    Effect.map(([row]) => row?.period ?? undefined),
  );

export interface Withdrawn {
  readonly status: "merged" | "merging" | "withdrawn";
  readonly id: ThreadId;
  readonly repo: string;
  readonly number: number;
}

export const Withdrawals = Context.Reference<Withdrawn[] | undefined>("@gram/server/Withdrawals", {
  defaultValue: () => undefined,
});

/** Only callers publishing the committed change need the affected worker ids. */
export const noteWithdrawals = (sql: SqlClient.SqlClient, state: WorkspaceState) =>
  Effect.gen(function* () {
    if (state.charter.mergeDefault === "whenReady") return;
    const notes = yield* Withdrawals;
    if (!notes) return;
    const rows = yield* sql<Withdrawn>`SELECT c.worker AS id,c.repo,c.number,
      CASE WHEN EXISTS (SELECT 1 FROM pr_merge_landed WHERE repo=c.repo AND number=c.number)
        THEN 'merged'
        WHEN EXISTS (SELECT 1 FROM merge_fences
          WHERE json_extract(launch,'$.pending.authorization')=d.grant_id
          AND json_extract(launch,'$.pending.threadId')=c.worker
          AND json_extract(launch,'$.pending.pr.repo')=c.repo COLLATE NOCASE
          AND json_extract(launch,'$.pending.pr.number')=c.number)
        THEN 'merging' ELSE 'withdrawn' END AS status
      FROM pr_creations c JOIN pr_merge_decisions d USING(repo,number)
      JOIN workspaces w ON w.id=c.workspace JOIN threads t ON t.id=c.worker
      WHERE c.workspace=${state.workspace.id} AND json_extract(w.data,'$.charter.mergeDefault')='whenReady'
      AND c.default_attempt IS NOT NULL AND d.kind='defaultArmed' AND d.owner=c.worker
      AND d.grant_id=json_extract(t.thread_json,'$.boundPr.mergeWhenReady.defaultAuthorization')`;
    notes.push(...rows);
  });
