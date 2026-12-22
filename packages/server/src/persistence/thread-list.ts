import type { Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SqlClient } from "../platform/unstable.ts";
import { sharedRead } from "./shared-read.ts";
import type { Decoded } from "./stored.ts";

/** A `threads` row as the lists read it. */
export interface ThreadRow {
  readonly id: string;
  readonly data: string;
}

/**
 * `decode`, which keeps what it made of each row and gives the same thread again while the row's
 * text is the same: a list read after one thread changed decodes that one, not every thread.
 * `keepOnly` forgets the rows no longer there.
 */
export const rememberedRows = (decode: (text: string) => Decoded<Thread>) => {
  const kept = new Map<string, { readonly data: string; readonly thread: Decoded<Thread> }>();
  return {
    decode: (row: ThreadRow): Decoded<Thread> => {
      const before = kept.get(row.id);
      if (before?.data === row.data) return before.thread;
      const thread = decode(row.data);
      kept.set(row.id, { data: row.data, thread });
      return thread;
    },
    keepOnly: (rows: ReadonlyArray<ThreadRow>): void => {
      if (kept.size <= rows.length) return;
      const there = new Set(rows.map((row) => row.id));
      for (const id of kept.keys()) if (!there.has(id)) kept.delete(id);
    },
  };
};

/**
 * Every open thread, in the sidebar's order. The list is kept while `threads_version` says no
 * thread changed. Once one has, everyone asking shares a read (`sharedRead`): a busy start asks from
 * dozens of places at once, and a copy of every thread for each of them fills the heap. A read
 * inside a transaction is its own, as it must see that transaction's writes and holds the
 * connection the shared read would wait for.
 */
export const makeThreadList = (
  sql: SqlClient.SqlClient,
  threadsOf: (rows: ReadonlyArray<ThreadRow>) => Effect.Effect<ReadonlyArray<Thread>>,
) => {
  let listed:
    | { readonly token: string | undefined; readonly threads: ReadonlyArray<Thread> }
    | undefined;

  const versionNow = sql<{
    token: string;
  }>`SELECT hex(token) AS token FROM threads_version`.pipe(Effect.map(([row]) => row?.token));
  const threadsNow = sql<ThreadRow>`SELECT id, thread_json AS data FROM threads
    ORDER BY sort_order, created_at`.pipe(Effect.flatMap(threadsOf));
  const keptAt = (token: string | undefined) =>
    token !== undefined && listed?.token === token ? listed.threads : undefined;

  const shared = sharedRead(
    Effect.gen(function* () {
      const token = yield* versionNow;
      const kept = keptAt(token);
      if (kept !== undefined) return kept;
      const threads = yield* threadsNow;
      listed = { token, threads };
      return threads;
    }),
  );

  return Effect.gen(function* () {
    const kept = keptAt(yield* versionNow);
    if (kept !== undefined) return kept;
    const inTransaction = Option.isSome(yield* Effect.serviceOption(sql.transactionService));
    return yield* inTransaction ? threadsNow : shared;
  });
};
