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
      for (const { id, repo, number } of notes) {
        const thread = yield* kit.findThread(id);
        if (!thread) continue;
        yield* kit.hub.publish({ type: "thread.upsert", thread });
        const ref = `${repo}#${number}`;
        yield* kit.runtimes
          .sendNotice(id, `merge:${ref}`, {
            text: `Automatic merging was turned off. Gram removed ${ref} from the automatic queue. Queue it manually if it should still merge.`,
          })
          .pipe(Effect.ignore);
      }
      return saved;
    });
