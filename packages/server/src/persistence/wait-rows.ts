import { NotFound, ThreadId, TurnId, WaitId, WaitItem } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import { decodeStored, readableRow, readableRows, type UnreadableLog } from "./stored.ts";
import type { ThreadStoreShape } from "./thread-store.ts";
import { isStaleSuggestion, resolvedWait, waitRowsOf } from "./wait-resolution.ts";

/** The store's methods over `wait_items`: a thread's Waiting on you, its news and its wakes. */
export type WaitRowsShape = Pick<
  ThreadStoreShape,
  | "listWaits"
  | "listResolvedWaits"
  | "getWait"
  | "putWait"
  | "replaceWait"
  | "threadsWithWaits"
  | "resolveWait"
  | "listWaitNews"
  | "markWaitsTold"
  | "listWaitWakes"
  | "clearWaitWakes"
  | "restoreWaitWakes"
  | "putWakeStop"
  | "wakeStopOf"
>;

const encodeItem = (item: WaitItem): string => JSON.stringify(Schema.encodeSync(WaitItem)(item));

/** `wait_items` as the store reads and writes it, over the store's own `run` and `tx`. */
export const makeWaitRows = ({
  sql,
  unreadable,
  run,
  tx,
}: {
  readonly sql: SqlClient.SqlClient;
  readonly unreadable: UnreadableLog;
  readonly run: <A, E, R>(
    effect: Effect.Effect<A, E | SqlError, R>,
  ) => Effect.Effect<A, Exclude<E, SqlError>, R>;
  readonly tx: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, Exclude<E | SqlError, SqlError>, R>;
}): WaitRowsShape => {
  const readWait = (threadId: ThreadId, id: WaitId) =>
    sql<{ item: string }>`SELECT item FROM wait_items
      WHERE thread_id = ${threadId} AND id = ${id}`.pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined
          ? Effect.succeed(undefined)
          : readableRow(
              unreadable,
              "wait_items",
              `${threadId}/${id}`,
              decodeStored(WaitItem, rows[0].item),
            ),
      ),
      Effect.flatMap((item) =>
        item === undefined || isStaleSuggestion(item)
          ? Effect.fail(new NotFound({ entity: "wait", id }))
          : Effect.succeed(item),
      ),
    );

  const writeWait = (
    threadId: ThreadId,
    item: WaitItem,
    toldAt: number | null | undefined,
    wakeAt: number | null = null,
  ) =>
    (toldAt === undefined
      ? sql`INSERT INTO wait_items
            (thread_id, id, message_id, created_at, resolved_at, person, item, wake_at)
          VALUES (${threadId}, ${item.id}, ${item.messageId ?? null}, ${item.createdAt},
            ${item.resolvedAt ?? null}, ${item.person ?? null}, ${encodeItem(item)},
            ${wakeAt})
          ON CONFLICT (thread_id, id) DO UPDATE SET message_id = excluded.message_id,
            resolved_at = excluded.resolved_at, item = excluded.item,
            wake_at = excluded.wake_at`
      : sql`INSERT INTO wait_items
            (thread_id, id, message_id, created_at, resolved_at, told_at, person, item, wake_at)
          VALUES (${threadId}, ${item.id}, ${item.messageId ?? null}, ${item.createdAt},
            ${item.resolvedAt ?? null}, ${toldAt}, ${item.person ?? null},
            ${encodeItem(item)}, ${wakeAt})
          ON CONFLICT (thread_id, id) DO UPDATE SET message_id = excluded.message_id,
            resolved_at = excluded.resolved_at, told_at = excluded.told_at,
            item = excluded.item, wake_at = excluded.wake_at`
    ).pipe(Effect.asVoid);

  const toldAtOf = (threadId: ThreadId, id: WaitId) =>
    sql<{ told_at: number | null }>`SELECT told_at FROM wait_items
      WHERE thread_id = ${threadId} AND id = ${id}`.pipe(
      Effect.map((rows) => rows[0]?.told_at ?? null),
    );

  return {
    putWakeStop: (threadId, turnId) =>
      run(
        sql`INSERT INTO wait_wake_stops (thread_id, turn_id) VALUES (${threadId}, ${turnId})
          ON CONFLICT (thread_id) DO UPDATE SET turn_id = excluded.turn_id`.pipe(Effect.asVoid),
      ),
    wakeStopOf: (threadId) =>
      run(
        sql<{ turn_id: string }>`SELECT turn_id FROM wait_wake_stops
          WHERE thread_id = ${threadId}`.pipe(
          Effect.map((rows) => (rows[0] === undefined ? undefined : TurnId.make(rows[0].turn_id))),
        ),
      ),
    listWaits: (threadId, which = "open") =>
      run(
        (which === "open"
          ? sql<{ id: string; item: string }>`SELECT id, item FROM wait_items
              WHERE thread_id = ${threadId} AND resolved_at IS NULL
              ORDER BY created_at, rowid`
          : sql<{ id: string; item: string }>`SELECT id, item FROM wait_items
              WHERE thread_id = ${threadId} ORDER BY created_at, rowid`
        ).pipe(
          Effect.flatMap((rows) =>
            readableRows(
              unreadable,
              "wait_items",
              rows,
              (r) => `${threadId}/${r.id}`,
              (r) => decodeStored(WaitItem, r.item),
            ),
          ),
          Effect.map(waitRowsOf(which)),
        ),
      ),
    listResolvedWaits: (threadId, since) =>
      run(
        sql<{ id: string; item: string }>`SELECT id, item FROM wait_items
          WHERE thread_id = ${threadId} AND resolved_at >= ${since}
          ORDER BY created_at, rowid`.pipe(
          Effect.flatMap((rows) =>
            readableRows(
              unreadable,
              "wait_items",
              rows,
              (r) => `${threadId}/${r.id}`,
              (r) => decodeStored(WaitItem, r.item),
            ),
          ),
          Effect.map(waitRowsOf("all")),
        ),
      ),
    getWait: (threadId, id) => run(readWait(threadId, id)),
    putWait: (threadId, item, toldAt) => run(writeWait(threadId, item, toldAt ?? null)),
    threadsWithWaits: run(
      sql<{ thread_id: ThreadId }>`SELECT DISTINCT thread_id FROM wait_items
        WHERE resolved_at IS NULL`.pipe(Effect.map((rows) => rows.map((row) => row.thread_id))),
    ),
    replaceWait: (threadId, item) => run(writeWait(threadId, item, undefined)),
    resolveWait: (threadId, id, resolution) =>
      tx(
        Effect.gen(function* () {
          const item = yield* readWait(threadId, id);
          const ownAgent = resolution?.by === "agent" && resolution.thread === undefined;
          if (resolution !== undefined && item.resolvedAt !== undefined) {
            if (ownAgent) {
              yield* sql`UPDATE wait_items SET told_at = ${resolution.at}, wake_at = NULL
                WHERE thread_id = ${threadId} AND id = ${id}`;
            }
            return item;
          }
          const { next, toldAt, wakeAt } = resolvedWait(
            item,
            resolution,
            yield* toldAtOf(threadId, id),
          );
          yield* writeWait(threadId, next, toldAt, wakeAt);
          return next;
        }),
      ),
    listWaitNews: (threadId) =>
      run(
        sql<{ id: string; item: string }>`SELECT id, item FROM wait_items
          WHERE thread_id = ${threadId}
            AND (told_at IS NULL OR (resolved_at IS NOT NULL AND told_at < resolved_at))
          ORDER BY created_at, rowid`.pipe(
          Effect.flatMap((rows) =>
            readableRows(
              unreadable,
              "wait_items",
              rows,
              (r) => `${threadId}/${r.id}`,
              (r) => decodeStored(WaitItem, r.item),
            ),
          ),
          Effect.map((items) => items.filter((item) => !isStaleSuggestion(item))),
        ),
      ),
    markWaitsTold: (threadId, items, at) =>
      items.length === 0
        ? Effect.void
        : tx(
            Effect.forEach(
              items,
              (item) =>
                sql`UPDATE wait_items SET told_at = CASE
                    WHEN resolved_at IS NOT ${item.resolvedAt ?? null} THEN NULL
                    WHEN COALESCE(json_extract(item, '$.revision'), 0) = ${item.revision ?? 0}
                      THEN MAX(${at}, COALESCE(resolved_at, ${at}))
                    ELSE told_at END,
                    wake_at = CASE
                      WHEN resolved_at IS ${item.resolvedAt ?? null}
                        AND COALESCE(json_extract(item, '$.revision'), 0) = ${item.revision ?? 0}
                        THEN NULL
                      ELSE wake_at END
                  WHERE thread_id = ${threadId} AND id = ${item.id}`,
              { discard: true },
            ),
          ),
    listWaitWakes: (threadId) =>
      run(
        (threadId === undefined
          ? sql<{ thread_id: string; id: string; wake_at: number }>`
              SELECT thread_id, id, wake_at FROM wait_items WHERE wake_at IS NOT NULL`
          : sql<{ thread_id: string; id: string; wake_at: number }>`
              SELECT thread_id, id, wake_at FROM wait_items
              WHERE thread_id = ${threadId} AND wake_at IS NOT NULL`
        ).pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              threadId: ThreadId.make(row.thread_id),
              id: WaitId.make(row.id),
              at: row.wake_at,
            })),
          ),
        ),
      ),
    clearWaitWakes: (threadId, ids) =>
      ids.length === 0
        ? Effect.succeed([])
        : tx(
            Effect.forEach(ids, (id) =>
              sql<{ id: string }>`UPDATE wait_items SET wake_at = NULL
                WHERE thread_id = ${threadId} AND id = ${id} AND wake_at IS NOT NULL
                RETURNING id`.pipe(Effect.map((rows) => rows.map((row) => WaitId.make(row.id)))),
            ).pipe(Effect.map((cleared) => cleared.flat())),
          ),
    restoreWaitWakes: (threadId, items, at) =>
      items.length === 0
        ? Effect.void
        : tx(
            Effect.forEach(
              items,
              (item) =>
                sql`UPDATE wait_items SET wake_at = ${at}
                  WHERE thread_id = ${threadId} AND id = ${item.id} AND wake_at IS NULL
                    AND resolved_at IS ${item.resolvedAt ?? null}
                    AND (told_at IS NULL OR told_at < resolved_at)`,
              { discard: true },
            ),
          ),
  };
};
