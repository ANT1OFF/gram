import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";

/**
 * The withdrawal and GitHub confirmation can commit in either order. Only the confirmation
 * proves a merge. Never replace a later explicit decision. Keep the revision of the withdrawal
 * on the existing receipt so other open servers can refresh just the affected workers.
 */
export const withdrawalOutcomes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE pr_creations ADD COLUMN withdrawn_revision INTEGER`;
  yield* sql`CREATE INDEX pr_creations_withdrawn ON pr_creations(withdrawn_revision)
    WHERE withdrawn_revision IS NOT NULL`;
  yield* sql`CREATE TRIGGER pr_default_withdrawn AFTER UPDATE OF kind ON pr_merge_decisions
    WHEN OLD.kind='defaultArmed' AND NEW.kind='uncertain' AND NEW.actor='settingOff'
    BEGIN
      UPDATE pr_creations SET withdrawn_revision=(SELECT rev FROM feed_revision WHERE id=0)
        WHERE repo=NEW.repo AND number=NEW.number AND worker=NEW.owner;
      UPDATE pr_merge_decisions SET kind='merged',actor='default'
        WHERE repo=NEW.repo AND number=NEW.number
        AND EXISTS (SELECT 1 FROM pr_merge_landed WHERE repo=NEW.repo AND number=NEW.number);
    END`;
  yield* sql`CREATE TRIGGER pr_withdrawal_landed AFTER INSERT ON pr_merge_landed BEGIN
    UPDATE pr_merge_decisions SET kind='merged',actor='default',
      at=CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
      WHERE repo=NEW.repo AND number=NEW.number AND kind='uncertain' AND actor='settingOff';
  END`;
  yield* sql`UPDATE pr_merge_decisions SET kind='merged',actor='default'
    WHERE kind='uncertain' AND actor='settingOff' AND (repo,number) IN
      (SELECT repo,number FROM pr_merge_landed)`;
});
