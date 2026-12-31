import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Worker } from "node:worker_threads";
import { UnknownError } from "effect/sql/SqlError";
import { SqlClient, SqlError } from "../platform/unstable.ts";
import { loadedFor } from "./late-loading.ts";
import * as UpdateSeal from "./update-seal.ts";

const BUSY_TIMEOUT_MS = 1_000;

const STATEMENT_CACHE = 32;

const STOP_TIMEOUT_MS = 2_000;

const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const message = (e) => (e instanceof Error ? e.message : String(e));
let db;
try {
  db = new DatabaseSync(workerData.filename, { readOnly: true });
  db.exec("PRAGMA busy_timeout = " + workerData.busyTimeoutMs);
  db.exec("PRAGMA query_only = 1");
  parentPort.postMessage({ kind: "ready" });
} catch (e) {
  parentPort.postMessage({ kind: "failed", message: message(e) });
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
  try {
    const rows = prepared(m.sql).all(...m.params);
    parentPort.postMessage({ kind: "rows", id: m.id, rows });
  } catch (e) {
    parentPort.postMessage({ kind: "error", id: m.id, message: message(e) });
  }
});
`;

type Reply =
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "rows"; readonly id: number; readonly rows: ReadonlyArray<unknown> }
  | { readonly kind: "error"; readonly id: number; readonly message: string };

interface ReadWorkerShape {
  readonly all: (
    sql: string,
    params: ReadonlyArray<unknown>,
  ) => Effect.Effect<Option.Option<ReadonlyArray<unknown>>, SqlError>;
}

export class ReadWorker extends Context.Service<ReadWorker, ReadWorkerShape>()(
  "@gram/server/ReadWorker",
) {}

interface Request {
  readonly id: number;
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
  readonly settle: (
    reply: Exclude<Reply, { readonly kind: "ready" | "failed" }> | undefined,
  ) => void;
}

/**
 * A read worker over `filename`, stopped with its scope, or before an update seals the database
 * (`update-seal.ts`), whose checkpoint must find no other reader on the file.
 */
export const layer = (filename: string): Layer.Layer<ReadWorker> =>
  Layer.effect(
    ReadWorker,
    Effect.gen(function* () {
      let usable = true;
      let sequence = 0;
      const queue: Array<Request> = [];
      let running: Request | undefined;
      const spawned = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: { filename, busyTimeoutMs: BUSY_TIMEOUT_MS, statementCache: STATEMENT_CACHE },
      });
      spawned.unref();
      const exited = Promise.withResolvers<void>();
      const settleAll = () => {
        usable = false;
        running?.settle(undefined);
        running = undefined;
        for (const request of queue.splice(0)) request.settle(undefined);
      };
      const next = () => {
        if (running !== undefined || !usable) return;
        running = queue.shift();
        if (running === undefined) return;
        const { id, sql, params } = running;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads has no origin argument.
        spawned.postMessage({ id, sql, params });
      };
      spawned.on("message", (reply: Reply) => {
        if (reply.kind === "failed") return settleAll();
        if (reply.kind === "ready") return;
        if (running?.id === reply.id) {
          const done = running;
          running = undefined;
          done.settle(reply);
        }
        next();
      });
      spawned.on("error", settleAll);
      spawned.on("exit", () => {
        settleAll();
        exited.resolve();
      });
      let stopping: Promise<void> | undefined;
      const stop = () =>
        (stopping ??= (async () => {
          usable = false;
          for (const request of queue.splice(0)) request.settle(undefined);
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node worker_threads has no origin argument.
          spawned.postMessage("stop");
          const timer = setTimeout(() => void spawned.terminate(), STOP_TIMEOUT_MS);
          await exited.promise;
          clearTimeout(timer);
        })());
      const unregister = UpdateSeal.beforeSeal(filename, Effect.promise(stop));
      yield* Effect.addFinalizer(() =>
        Effect.promise(stop).pipe(Effect.ensuring(Effect.sync(unregister))),
      );
      return ReadWorker.of({
        all: (sql, params) =>
          Effect.callback<Option.Option<ReadonlyArray<unknown>>, SqlError>((resume) => {
            if (!usable) return resume(Effect.succeed(Option.none()));
            const request: Request = {
              id: sequence++,
              sql,
              params,
              settle: (reply) => {
                if (reply === undefined) resume(Effect.succeed(Option.none()));
                else if (reply.kind === "rows") resume(Effect.succeed(Option.some(reply.rows)));
                else
                  resume(
                    Effect.fail(
                      new SqlError({
                        reason: new UnknownError({
                          cause: undefined,
                          message: reply.message,
                          operation: "read worker",
                        }),
                      }),
                    ),
                  );
              },
            };
            queue.push(request);
            next();
            return Effect.sync(() => {
              const at = queue.indexOf(request);
              if (at >= 0) queue.splice(at, 1);
            });
          }),
      });
    }),
  );

/**
 * `sql` with `params`, read on the worker when there is one and it is working, else on the main
 * connection. For read-only statements only.
 */
export const readOffLoop = <A extends object>(
  sql: string,
  params: ReadonlyArray<unknown>,
): Effect.Effect<ReadonlyArray<A>, SqlError, SqlClient.SqlClient> =>
  Effect.gen(function* () {
    const client = yield* SqlClient.SqlClient;
    const worker = yield* Effect.serviceOption(ReadWorker);
    const isLoaded = yield* loadedFor(client, sql, params);
    if (isLoaded && Option.isSome(worker)) {
      const rows = yield* worker.value.all(sql, params);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the read worker runs the caller's own query, whose rows are the A it names
      if (Option.isSome(rows)) return rows.value as ReadonlyArray<A>;
    }
    return yield* client.unsafe<A>(sql, params);
  });

/** The read worker in the context building a service, to hand to the reads it runs later. */
export const captureReadWorker = Effect.serviceOption(ReadWorker);

/** `effect` with `worker`, when there is one, for its {@link readOffLoop} reads. */
export const withReadWorker =
  (worker: Option.Option<ReadWorkerShape>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, Exclude<R, ReadWorker>> =>
    Option.isSome(worker)
      ? Effect.provideService(effect, ReadWorker, worker.value)
      : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- without a worker, nothing in the effect asks for one
        (effect as Effect.Effect<A, E, Exclude<R, ReadWorker>>);
