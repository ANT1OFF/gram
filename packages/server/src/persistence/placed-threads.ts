import { CLOSED_THREADS_LIMIT, type ClosedThread, Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import { type Decoded, decodeStored, type FieldPath, mapDecoded } from "./stored.ts";

/** Every thread kept here, whatever its state, for a check that must not miss one. */
export interface PlacedThreads {
  /** Open, archived and closed ones, and those just being reopened, which may be in here twice. */
  readonly threads: ReadonlyArray<Thread>;
  /** Some thread's row can't be read, or older closed ones are forgotten, so one may be missing. */
  readonly missing: boolean;
}

type ClosedRow = { readonly thread_id: string; readonly data: string; readonly closed_at: number };

/** A closed thread's row as it is taken off the list. */
export type TakenRow = ClosedRow & { readonly workers: string | null };

/** The closed threads' rows, newest first, each as far as it can be read. */
export const closedRows = (
  sql: SqlClient.SqlClient,
): Effect.Effect<
  ReadonlyArray<{
    readonly id: string;
    readonly closedAt: number;
    readonly read: Decoded<ClosedThread>;
  }>,
  SqlError
> =>
  sql<ClosedRow>`SELECT thread_id, data, closed_at FROM closed_threads
    ORDER BY closed_at DESC, rowid DESC`.pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        id: row.thread_id,
        closedAt: Number(row.closed_at),
        read: mapDecoded(decodeStored(Thread, row.data), (thread) => ({
          thread,
          closedAt: Number(row.closed_at),
        })),
      })),
    ),
  );

/**
 * Reads `PlacedThreads`, without the threads closed before `closedSince`, readable or not. The store
 * keeps only the last closed ones, so a full list that holds none from before then may have
 * forgotten one that belongs here. A thread is off the closed list before it is open again, so the
 * store says what it took off (`taken`) and what puts it in a list again or deletes it for good
 * (`settling`).
 */
export const makePlacedThreads = <E, R>(
  sql: SqlClient.SqlClient,
  open: Effect.Effect<
    {
      readonly threads: ReadonlyArray<Thread>;
      readonly unknown: ReadonlyArray<string>;
      readonly unknownParked: ReadonlyArray<string>;
    },
    E,
    R
  >,
  unreadable: (table: string, key: string, paths: ReadonlyArray<FieldPath>) => Effect.Effect<void>,
) => {
  const reopening = new Map<string, Thread>();
  return {
    taken: (thread: Thread): void => void reopening.set(thread.id, thread),
    settling: <A, E2, R2>(id: string, effect: Effect.Effect<A, E2, R2>) =>
      Effect.tap(effect, () => Effect.sync(() => reopening.delete(id))),
    read: (closedSince = 0) =>
      Effect.gen(function* () {
        const { threads, unknown, unknownParked } = yield* open;
        let missing = unknown.length > 0 || unknownParked.length > 0;
        const closed: Array<Thread> = [];
        const rows = yield* closedRows(sql);
        const oldest = rows.at(-1);
        if (rows.length >= CLOSED_THREADS_LIMIT && oldest !== undefined)
          missing ||= oldest.closedAt >= closedSince;
        for (const { id, closedAt, read } of rows) {
          if (closedAt < closedSince) continue;
          if (read.ok) closed.push(read.value.thread);
          else {
            missing = true;
            yield* unreadable("closed_threads", id, read.paths);
          }
        }
        return { threads: [...threads, ...closed, ...reopening.values()], missing };
      }),
  };
};
