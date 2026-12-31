import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { classifySqliteError, ConnectionError } from "effect/sql/SqlError";
import { Worker } from "node:worker_threads";
import { SqlClient, SqlError, SqlStatement, type SqlConnection } from "../platform/unstable.ts";
import { CAPTURE_SOURCE } from "./kept-capture.ts";
import { isNamingThreads } from "./late-loading.ts";
import type { LateMessages } from "./late-messages.ts";
import { type KeptRow, WORKED_OUT_COLUMNS, WORKED_OUT_TABLES } from "./kept-rows.ts";

const BUSY_TIMEOUT_MS = 5_000;

const STATEMENT_CACHE = 200;

const STOP_TIMEOUT_MS = 10_000;

const WORKER_SOURCE =
  CAPTURE_SOURCE +
  String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const errorOf = (e) =>
  e instanceof Error
    ? { message: e.message, code: e.code, errcode: e.errcode, errstr: e.errstr, prepare: e.gramPrepare === true }
    : { message: String(e) };
let db;
let capture;
try {
  db = new DatabaseSync(workerData.filename);
  db.exec("PRAGMA busy_timeout = " + workerData.busyTimeoutMs);
  // Switching to WAL can fail with SQLITE_BUSY without invoking the busy handler: retry it until
  // the busy timeout has passed, as SqliteClient does.
  const deadline = Date.now() + workerData.busyTimeoutMs;
  for (;;) {
    try {
      db.prepare("PRAGMA journal_mode = WAL").get();
      break;
    } catch (e) {
      if (!(e && (e.errcode & 0xff) === 5) || Date.now() >= deadline) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  if (workerData.workedOut !== undefined) capture = makeCapture(db, workerData.workedOut);
  parentPort.postMessage({ kind: "ready" });
} catch (e) {
  parentPort.postMessage({ kind: "failed", error: errorOf(e) });
  process.exit(1);
}
const statements = new Map();
const prepared = (sql) => {
  let statement = statements.get(sql);
  if (statement !== undefined) {
    statements.delete(sql);
  } else {
    statement = db.prepare(sql);
    if (statements.size >= workerData.statementCache) {
      statements.delete(statements.keys().next().value);
    }
  }
  statements.set(sql, statement);
  return statement;
};
const execute = (m) => {
  let statement;
  try {
    statement = m.prepared ? prepared(m.sql) : db.prepare(m.sql);
  } catch (e) {
    e.gramPrepare = true;
    throw e;
  }
  statement.setReadBigInts(m.safeIntegers);
  if (m.mode === "values") {
    statement.setReturnArrays(true);
    try {
      return statement.all(...m.params);
    } finally {
      statement.setReturnArrays(false);
    }
  }
  if (m.mode === "rows" || statement.columns().length > 0) return statement.all(...m.params);
  const result = statement.run(...m.params);
  return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
};
// A write is answered with its changes first, and committed once the other side has kept them.
let held;
const changedOr = (result, id) => {
  const rows = capture.changes();
  if (rows.length > 0) {
    held = { result };
    parentPort.postMessage({ kind: "changed", id, rows });
    return true;
  }
  return false;
};
const commitHeld = () => {
  const { result } = held;
  held = undefined;
  db.exec("COMMIT");
  capture.end();
  return result;
};
// Rows the store has already, put here late, some perhaps a second time: they are no change.
const bound = (value) => (Number.isInteger(value) ? BigInt(value) : value);
const keys = new Map();
const keyOf = (table) => {
  let key = keys.get(table);
  if (key === undefined) {
    key = db.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").all(table).map(({ name }) => '"' + name + '"').join(", ");
    keys.set(table, key);
  }
  return key;
};
const fill = (rows) => {
  const quoted = (name) => '"' + name.replaceAll('"', '""') + '"';
  for (const { table, place, row } of rows) {
    const columns = Object.keys(row);
    const isFree = place !== 0 &&
      prepared("SELECT 1 FROM " + quoted(table) + " WHERE rowid = ?").get(BigInt(place)) === undefined;
    const names = [...(isFree ? ["rowid"] : []), ...columns.map(quoted)];
    prepared("INSERT INTO " + quoted(table) + " (" + names.join(", ") + ") VALUES (" + names.map(() => "?").join(", ") +
      ") ON CONFLICT (" + keyOf(table) + ") DO NOTHING")
      .run(...(isFree ? [BigInt(place)] : []), ...Object.values(row).map(bound));
  }
};
const fillApart = (rows) => {
  if (db.isTransaction) return capture.unseen(() => fill(rows));
  db.exec("BEGIN IMMEDIATE");
  try {
    fill(rows);
    db.exec("COMMIT");
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
};
const NO_WRITE = /^\s*(?:SELECT|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|ANALYZE|EXPLAIN)\b/i;
const executeKept = (m) => {
  if (m.fill !== undefined) return { result: fillApart(m.fill) };
  if (m.kept) return { result: commitHeld() };
  if (m.sql === "COMMIT") {
    if (changedOr([], m.id)) return undefined;
    const result = execute(m);
    capture.end();
    return { result };
  }
  if (!db.isTransaction && !NO_WRITE.test(m.sql)) {
    db.exec("BEGIN IMMEDIATE");
    try {
      capture.begin();
      held = undefined;
      const result = execute(m);
      if (changedOr(result, m.id)) return undefined;
      held = { result };
      return { result: commitHeld() };
    } catch (e) {
      held = undefined;
      capture.end();
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }
  }
  const result = execute(m);
  if (db.isTransaction && !capture.open()) capture.begin();
  else if (!db.isTransaction && capture.open()) capture.end();
  return { result };
};
parentPort.on("message", (m) => {
  if (m === "stop") {
    try {
      db.close();
    } catch {
      // The thread ends either way.
    }
    parentPort.close();
    return;
  }
  const start = performance.now();
  try {
    const done = capture === undefined ? { result: execute(m) } : executeKept(m);
    if (done === undefined) return;
    parentPort.postMessage({ kind: "ok", id: m.id, result: done.result, inTx: db.isTransaction, ms: performance.now() - start });
  } catch (e) {
    parentPort.postMessage({ kind: "error", id: m.id, error: errorOf(e), inTx: db.isTransaction, ms: performance.now() - start });
  }
});
`;

interface WorkerError {
  readonly message: string;
  readonly code?: unknown;
  readonly errcode?: unknown;
  readonly errstr?: unknown;
  readonly prepare?: boolean;
}

type Reply =
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly error: WorkerError }
  | {
      readonly kind: "ok";
      readonly id: number;
      readonly result: unknown;
      readonly inTx: boolean;
      readonly ms: number;
    }
  | { readonly kind: "changed"; readonly id: number; readonly rows: ReadonlyArray<KeptRow> }
  | {
      readonly kind: "error";
      readonly id: number;
      readonly error: WorkerError;
      readonly inTx: boolean;
      readonly ms: number;
    };

type Mode = "rows" | "raw" | "values";

const isMessageRow = ({ table }: KeptRow) =>
  table === "messages" || table === "closed_messages" || table === "message_progress";

/** A statement the worker ran: for the perf probe (`perf/sqlite-probe.ts`) only. */
export interface ObservedStatement {
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
  /** SQLite's own time on the worker, without the trip there and back. */
  readonly ms: number;
}

/** Told of every statement any writer worker runs: by tests, and while a start is timed. */
export const statementObservers = new Set<(statement: ObservedStatement) => void>();

const sqlError = (error: WorkerError, message: string, operation: string) =>
  new SqlError({
    reason: classifySqliteError(
      Object.assign(new Error(error.message), {
        code: error.code,
        errcode: error.errcode,
        errstr: error.errstr,
        ...(typeof error.errcode === "number" ? { errno: error.errcode } : {}),
      }),
      { message, operation },
    ),
  });

const closedError = () =>
  new SqlError({
    reason: new ConnectionError({
      cause: undefined,
      message: "SQLite writer worker has stopped",
      operation: "execute",
    }),
  });

/** Marks a client whose worker has stopped, for `durableSqliteLayer` to replace it. */
export const writerStopped = Symbol("SQLite writer worker stopped");

/** Ends the worker as a crash would: for tests only. */
export const crashWriter = Symbol("crash SQLite writer worker");

export interface WriterClient extends SqlClient.SqlClient {
  readonly [writerStopped]: () => boolean;
  readonly [crashWriter]: () => Promise<void>;
}

export const isWriterClient = (sql: SqlClient.SqlClient): sql is WriterClient =>
  writerStopped in sql;

/**
 * Keeps every transaction somewhere else before it is committed here. A `save` that fails leaves
 * nobody knowing whether it was kept: the transaction is not committed, the worker stops, and `lost`
 * is told, as it is when the worker dies. This file is then not to be used again.
 */
export interface WriterKeep {
  readonly save: (rows: ReadonlyArray<KeptRow>) => Promise<void>;
  readonly lost: (reason: string) => void;
  /** The messages this database was made without. */
  readonly late?: LateMessages;
}

/** On a connection: puts threads' rows, read from the store, in the database if they still aren't. */
export const fillThreads = Symbol("fill threads");

/** Puts a page of the messages of `ids` in; after the last, they are there. */
export type FillThreads = (
  ids: ReadonlyArray<string>,
  rows: ReadonlyArray<KeptRow>,
  isLast: boolean,
) => Effect.Effect<void, SqlError>;

export interface FillingConnection extends SqlConnection {
  readonly [fillThreads]: FillThreads;
}

export const isFilling = (connection: SqlConnection): connection is FillingConnection =>
  fillThreads in connection;

/** Loads those of `ids` still waiting, a page at a time. */
export const loadGroup = (
  late: LateMessages,
  ids: ReadonlyArray<string>,
  fill: FillThreads,
): Effect.Effect<void, SqlError> =>
  Effect.suspend(() => {
    const wanted = late.among(ids);
    if (wanted.length === 0) return Effect.void;
    const pages = late.read(wanted)[Symbol.asyncIterator]();
    const next = Effect.tryPromise({
      try: () => pages.next(),
      catch: (cause) =>
        new SqlError({
          reason: new ConnectionError({
            cause,
            message: "A thread's messages could not be loaded from the store",
            operation: "load",
          }),
        }),
    });
    return Effect.gen(function* () {
      for (;;) {
        const page = yield* next;
        if (page.done === true) return yield* fill(wanted, [], true);
        yield* fill(wanted, page.value.rows, false);
      }
    });
  });

/**
 * Loads threads a group at a time. A group is loaded once for everybody who asks at the same time,
 * and holds up nobody who wants others. Opening one thread doesn't wait for a group it is part of,
 * which may be stuck on another thread, but loads it alone: a page put in again adds nothing.
 */
export const sharedLoads = (late: LateMessages, fill: FillThreads) => {
  const underWay = new Set<{ readonly ids: ReadonlySet<string>; readonly ended: Latch.Latch }>();
  const load = (ids: ReadonlyArray<string>): Effect.Effect<void, SqlError> =>
    Effect.suspend(() => {
      const waiting = late.among(ids);
      const others = [...underWay].filter(
        (group) =>
          (ids.length > 1 || group.ids.size === 1) && waiting.some((id) => group.ids.has(id)),
      );
      const group = late.batches(
        waiting.filter((id) => !others.some((other) => other.ids.has(id))),
      )[0];
      if (group === undefined)
        return others[0] === undefined
          ? Effect.void
          : Effect.andThen(others[0].ended.await, load(ids));
      const own = { ids: new Set(group), ended: Latch.makeUnsafe(false) };
      underWay.add(own);
      return loadGroup(late, group, fill).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            underWay.delete(own);
            return own.ended.open;
          }),
        ),
        Effect.andThen(load(ids)),
      );
    });
  return load;
};

/**
 * A SQL client over `filename` whose one connection lives on a worker thread, closed (and so
 * checkpointed) with its scope.
 */
export const layer = (options: {
  readonly filename: string;
  readonly keep?: WriterKeep | undefined;
}): Layer.Layer<SqlClient.SqlClient, SqlError> =>
  Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function* () {
      const spawned = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: {
          filename: options.filename,
          busyTimeoutMs: BUSY_TIMEOUT_MS,
          statementCache: STATEMENT_CACHE,
          ...(options.keep === undefined
            ? {}
            : { workedOut: { tables: WORKED_OUT_TABLES, columns: WORKED_OUT_COLUMNS } }),
        },
      });
      spawned.unref();
      let stopped = false;
      let stopping: Promise<void> | undefined;
      let inTransaction = false;
      let sequence = 0;
      const pending = new Map<number, (reply: Reply | undefined) => void>();
      const exited = Promise.withResolvers<void>();
      const ready = Promise.withResolvers<WorkerError | undefined>();
      const stopAll = () => {
        stopped = true;
        ready.resolve({ message: "SQLite writer worker exited before it was ready" });
        for (const settle of pending.values()) settle(undefined);
        pending.clear();
      };
      const committing = new Set<number>();
      const wentWithAnUndoneLoad = ({ row, key }: KeptRow) =>
        row === null && options.keep?.late?.isWaiting(String(key[0])) === true;
      const keepThenCommit = (id: number, changed: ReadonlyArray<KeptRow>) => {
        if (options.keep === undefined) return;
        const rows = changed.filter((each) => !(isMessageRow(each) && wentWithAnUndoneLoad(each)));
        const kept = rows.length === 0 ? Promise.resolve() : options.keep.save(rows);
        kept.then(
          () => {
            committing.add(id);
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads has no origin argument.
            spawned.postMessage({ id, kept: true });
          },
          () => {
            stopAll();
            options.keep?.lost("a write could not be kept");
            void spawned.terminate();
          },
        );
      };
      spawned.on("message", (reply: Reply) => {
        if (reply.kind === "ready") return ready.resolve(undefined);
        if (reply.kind === "failed") return ready.resolve(reply.error);
        if (reply.kind === "changed") return keepThenCommit(reply.id, reply.rows);
        inTransaction = reply.inTx;
        if (committing.delete(reply.id) && reply.kind === "error")
          options.keep?.lost("a kept write could not be committed here");
        const settle = pending.get(reply.id);
        pending.delete(reply.id);
        settle?.(reply);
      });
      spawned.on("error", () => {
        stopAll();
        options.keep?.lost("the writer worker failed");
      });
      spawned.on("exit", () => {
        if (stopping === undefined) options.keep?.lost("the writer worker stopped");
        stopAll();
        exited.resolve();
      });

      const stop = () =>
        (stopping ??= (async () => {
          if (!stopped) {
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads has no origin argument.
            spawned.postMessage("stop");
          }
          const timer = setTimeout(() => void spawned.terminate(), STOP_TIMEOUT_MS);
          await exited.promise;
          clearTimeout(timer);
        })());
      yield* Effect.addFinalizer(() => Effect.promise(stop));
      const failed = yield* Effect.promise(() => ready.promise);
      if (failed !== undefined) {
        void spawned.terminate();
        return yield* Effect.fail(sqlError(failed, "Failed to open database", "connect"));
      }

      const send = (
        message: Record<string, unknown>,
        sql: string,
        params: ReadonlyArray<unknown>,
      ) =>
        Effect.uninterruptible(
          Effect.callback<unknown, SqlError>((resume) => {
            if (stopped) return resume(Effect.fail(closedError()));
            const id = sequence++;
            pending.set(id, (reply) => {
              if (reply === undefined) return resume(Effect.fail(closedError()));
              if (reply.kind === "ok" || reply.kind === "error") {
                for (const observe of statementObservers) observe({ sql, params, ms: reply.ms });
              }
              if (reply.kind === "ok") return resume(Effect.succeed(reply.result));
              if (reply.kind === "error")
                return resume(
                  Effect.fail(
                    reply.error.prepare === true
                      ? sqlError(reply.error, "Failed to prepare statement", "prepare")
                      : sqlError(reply.error, "Failed to execute statement", "execute"),
                  ),
                );
            });
            // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads has no origin argument.
            spawned.postMessage({ ...message, id });
          }),
        );
      const late = options.keep?.late;
      const fill: FillThreads = (ids, rows, isLast) =>
        Effect.suspend(() => {
          const wanted = new Set(late?.among(ids));
          if (wanted.size === 0) return Effect.void;
          const own = rows.filter(({ key }) => wanted.has(String(key[0])));
          return Effect.uninterruptible(
            send({ fill: own }, "load messages", []).pipe(
              Effect.map(() => {
                if (isLast) late?.filled([...wanted], inTransaction);
              }),
            ),
          );
        });
      const run = (sql: string, params: ReadonlyArray<unknown>, mode: Mode, prepared: boolean) =>
        Effect.withFiber((fiber) => {
          const statement = send(
            {
              sql,
              params,
              mode,
              prepared,
              safeIntegers: Context.get(fiber.context, SqlClient.SafeIntegers),
            },
            sql,
            params,
          );
          if (late === undefined || late.done) return statement;
          const followed = Effect.onExit(statement, (exit) =>
            Effect.sync(() => late.ran(sql, exit._tag === "Failure")),
          );
          const needed = late.neededBy(sql, params, isNamingThreads(fiber.context));
          if (needed.length === 0) return followed;
          return Effect.forEach(late.batches(needed), (ids) => loadGroup(late, ids, fill), {
            discard: true,
          }).pipe(Effect.andThen(followed));
        });

      const crash = async () => {
        await spawned.terminate();
        await exited.promise;
      };
      const connection: FillingConnection & {
        readonly isTransaction: () => boolean;
        readonly [crashWriter]: () => Promise<void>;
      } = {
        isTransaction: () => inTransaction,
        [crashWriter]: crash,
        [fillThreads]: fill,
        execute: (sql, params, transformRows) =>
          run(sql, params, "rows", true).pipe(
            Effect.map((rows) => {
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the worker answers each mode with the rows SQLite gives for it
              const array = rows as ReadonlyArray<object>;
              return transformRows === undefined ? array : transformRows(array);
            }),
          ),
        executeRaw: (sql, params) => run(sql, params, "raw", true),
        executeValues: (sql, params) =>
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the worker answers each mode with the rows SQLite gives for it
          run(sql, params, "values", true) as Effect.Effect<
            ReadonlyArray<ReadonlyArray<unknown>>,
            SqlError
          >,
        executeValuesUnprepared: (sql, params) =>
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the worker answers each mode with the rows SQLite gives for it
          run(sql, params, "values", false) as Effect.Effect<
            ReadonlyArray<ReadonlyArray<unknown>>,
            SqlError
          >,
        executeUnprepared: (sql, params, transformRows) =>
          run(sql, params ?? [], "rows", false).pipe(
            Effect.map((rows) => {
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the worker answers each mode with the rows SQLite gives for it
              const array = rows as ReadonlyArray<object>;
              return transformRows === undefined ? array : transformRows(array);
            }),
          ),
        executeStream: () => Stream.die("executeStream not implemented"),
      };
      const { acquirer, borrower, onCommitFailure, transactionAcquirer } =
        SqlClient.makeSqliteAcquirers({
          connection: Effect.succeed(connection),
          semaphore: yield* Semaphore.make(1),
          isTransaction: (conn) => conn.isTransaction(),
        });
      const client = yield* SqlClient.make({
        driver: "gram-writer-worker",
        acquirer,
        borrower,
        compiler: SqlStatement.makeCompilerSqlite(),
        transactionAcquirer,
        onCommitFailure,
        releaseSavepoint: (name) => `RELEASE SAVEPOINT ${name}`,
        beginTransaction: "BEGIN IMMEDIATE",
        spanAttributes: [["db.system.name", "sqlite"]],
      });
      return Object.assign(client, {
        [writerStopped]: () => stopped,
        [crashWriter]: crash,
      }) satisfies WriterClient;
    }),
  ).pipe(Layer.provide(Reactivity.layer));
