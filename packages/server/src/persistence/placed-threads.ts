import { type ClosedThread, Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import { type Decoded, decodeStored, type FieldPath, mapDecoded } from "./stored.ts";

/** Every thread kept here, whatever its state, for a check that must not miss one. */
export interface PlacedThreads {
  /** Open, archived and closed ones, and those just being reopened, which may be in here twice. */
  readonly threads: ReadonlyArray<Thread>;
  /** Some thread's row can't be read, so one may be missing. */
  readonly missing: boolean;
}

type ClosedRow = { readonly thread_id: string; readonly data: string; readonly closed_at: number };

/** A closed thread's row as it is taken off the list. */
export type TakenRow = ClosedRow & { readonly workers: string | null };

/** The closed threads' rows, newest first, each as far as it can be read. */
export const closedRows = (
  sql: SqlClient.SqlClient,
): Effect.Effect<
  ReadonlyArray<{ readonly id: string; readonly read: Decoded<ClosedThread> }>,
  SqlError
> =>
  sql<ClosedRow>`SELECT thread_id, data, closed_at FROM closed_threads
    ORDER BY closed_at DESC, rowid DESC`.pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        id: row.thread_id,
        read: mapDecoded(decodeStored(Thread, row.data), (thread) => ({
          thread,
          closedAt: Number(row.closed_at),
        })),
      })),
    ),
  );

/**
 * Reads `PlacedThreads`. A thread is off the closed list before it is open again, so the store says
 * what it took off (`taken`) and what puts it in a list again or deletes it for good (`settling`).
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
    read: Effect.gen(function* () {
      const { threads, unknown, unknownParked } = yield* open;
      let missing = unknown.length > 0 || unknownParked.length > 0;
      const closed: Array<Thread> = [];
      for (const { id, read } of yield* closedRows(sql)) {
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
