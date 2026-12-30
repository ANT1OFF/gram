import type { Thread, ThreadId, ThreadSummary } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { LedgerRead } from "../persistence/ledger-reads.ts";
import type { SummaryItems } from "../persistence/thread-list.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";

export type SnapshotItems = SummaryItems & { readonly ledger: LedgerRead };

export const threadSnapshots = (
  store: Pick<ThreadStoreShape, "listThreads" | "summaryItems" | "getThread" | "ledgerReads">,
  runtimes: ReadonlyMap<ThreadId, unknown>,
  summary: (thread: Thread, stored?: SnapshotItems) => Effect.Effect<ThreadSummary>,
) => ({
  snapshot: Effect.gen(function* () {
    const threads = yield* store.listThreads;
    const cold = threads.filter((thread) => !runtimes.has(thread.id));
    if (cold.length === 0) return yield* Effect.forEach(threads, (thread) => summary(thread));
    const items = yield* store.summaryItems;
    const records = yield* store.ledgerReads(cold.map((thread) => thread.id));
    return yield* Effect.forEach(threads, (thread) => {
      const ledger = records.get(thread.id);
      const stored = items.get(thread.id);
      return summary(thread, ledger && stored ? { ...stored, ledger } : undefined);
    });
  }),
  summaryOf: (threadId: ThreadId) =>
    store.getThread(threadId).pipe(
      Effect.option,
      Effect.flatMap((thread) =>
        Option.isNone(thread) ? Effect.succeed(undefined) : summary(thread.value),
      ),
    ),
});
