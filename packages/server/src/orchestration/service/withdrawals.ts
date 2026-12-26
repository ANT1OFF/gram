import type { ThreadId, WorkspaceId } from "@gram/contracts";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { EventHub } from "../../events/event-hub.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { SqlClient } from "../../platform/unstable.ts";
import * as Effect from "effect/Effect";
import { Withdrawals, type Withdrawn } from "../../persistence/default-period.ts";
import type { OrchestrationKit } from "./kit.ts";

/** Publish only committed withdrawals. Re-read the worker in case a manual arm raced the save. */
export const publishWithdrawals =
  (kit: OrchestrationKit) =>
  <A, E, R>(write: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const notes: Withdrawn[] = [];
      const saved = yield* write.pipe(Effect.provideService(Withdrawals, notes));
      for (const { id, repo, number, status } of notes) {
        const thread = yield* kit.findThread(id);
        if (!thread) continue;
        yield* kit.hub.publish({ type: "thread.upsert", thread });
        const ref = `${repo}#${number}`;
        const text =
          status === "merged"
            ? `Gram had already merged ${ref} when automatic merging was turned off.`
            : status === "merging"
              ? `Gram was already merging ${ref} when automatic merging was turned off. The merge may still complete.`
              : `Automatic merging was turned off. Gram removed ${ref} from the automatic queue. Queue it manually if it should still merge.`;
        yield* kit.runtimes
          .sendNotice(id, `merge:${ref}`, { text, wordsFrom: [] })
          .pipe(Effect.ignore);
      }
      return saved;
    });

/**
 * Other writers cannot publish to this hub. Follow the indexed withdrawal revisions from
 * server startup, re-reading the latest binding so a subsequent manual arm wins. Only the
 * writer sends notices. Replaying a revision is harmless for a client that already saw it.
 */
export const WithdrawalRefreshLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ThreadStore;
    const hub = yield* EventHub;
    const [start] = yield* sql<{ rev: number }>`SELECT rev FROM feed_revision WHERE id=0`;
    let since = start!.rev;
    const refresh = Effect.gen(function* () {
      const rows = yield* sql<{ worker: ThreadId; workspace: WorkspaceId; revision: number }>`
        SELECT worker, workspace, withdrawn_revision AS revision FROM pr_creations
        WHERE withdrawn_revision > ${since} ORDER BY withdrawn_revision`;
      if (!rows.length) return;
      yield* hub.publish({ type: "workspaces.changed" });
      for (const { worker, workspace, revision } of rows) {
        const thread = yield* store.getThread(worker).pipe(Effect.orElseSucceed(() => undefined));
        if (thread) yield* hub.publish({ type: "thread.upsert", thread });
        yield* hub.publish({ type: "orchestration.changed", workspaceId: workspace });
        since = revision;
      }
    });
    yield* refresh.pipe(
      Effect.catch(() => Effect.logWarning("Could not refresh automatic merge withdrawals")),
      Effect.repeat(Schedule.spaced("2 seconds")),
      Effect.forkScoped,
    );
  }),
);
