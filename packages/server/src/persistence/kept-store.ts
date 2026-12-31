import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ENDPOINT_UNUSABLE, type EndpointSetting, ServerConfig } from "../config.ts";
import { bearerOf } from "../embedding/endpoint.ts";
import { eventSinkFile, fillOutbox } from "../embedding/outbox.ts";
import { KeptStoreClient, type KeptStoreOptions, type StoredThread } from "./kept-client.ts";
import { besideFrom } from "./kept-beside.ts";
import { fillFolder, watchFolder } from "./kept-folder.ts";
import {
  type KeptRow,
  copyDatabase,
  fillDatabase,
  migratedWrite,
  removeDatabase,
} from "./kept-rows.ts";
import { MIGRATIONS_TABLE, MigrationsLayer, migrations } from "./migrations.ts";
import type { WriterKeep } from "./writer-worker.ts";

export interface KeptDatabase {
  /** A database made afresh for this start: nothing in it is only there. */
  readonly filename: string;
  readonly keep: WriterKeep;
  /** Keeps what is no table of the database: the small files, and the event sink's outbox. */
  readonly beside: (rows: ReadonlyArray<KeptRow>) => void;
  /** When the process before this one died, if it did not stop in order. */
  readonly diedAt?: number;
  /** Waits until the store has the small files as they are now. */
  readonly settled: Effect.Effect<void>;
  /** This process's hold on the state: a later one's is higher. */
  readonly epoch: number;
}

const isMigrated = (applied: ReadonlySet<string>) => {
  const all = Object.keys(migrations);
  return applied.size === all.length && all.every((key) => applied.has(key));
};

const migrationOf = ({ row }: KeptRow) =>
  `${String(row?.["migration_id"]).padStart(4, "0")}_${String(row?.["name"])}`;

/**
 * Takes the state from the store, and makes a database of it in `directory`, migrated, that this
 * process works on. What a migration changed is kept as one write before anything else is. With no
 * migration to run, threads' messages are left to be loaded when first asked for
 * (`late-messages.ts`): a migration sees them all. Nor does a message wait whose thread is gone: it
 * fits only in a database being made, which checks no reference.
 */
export const openKeptDatabase = (
  directory: string,
  options: KeptStoreOptions,
): Effect.Effect<KeptDatabase, unknown, Scope.Scope> =>
  Effect.gen(function* () {
    const filename = join(directory, "gram-v1.scratch.db");
    const before = join(directory, "gram-v1.before.db");
    const client = new KeptStoreClient(options);
    yield* Effect.acquireRelease(
      Effect.tryPromise(() => client.take()),
      () => Effect.promise(() => client.release()),
    );
    let migrates = true;
    let loadedRows = 0;
    const from = performance.now();
    yield* Effect.tryPromise(async () => {
      mkdirSync(directory, { recursive: true });
      const beside: Array<KeptRow> = [];
      const applied = new Set<string>();
      const there = new Set<unknown>();
      const canWait = ({ id, live }: StoredThread) =>
        isMigrated(applied) && (!live || there.has(id));
      const noting = async function* () {
        for await (const page of client.pages(canWait)) {
          loadedRows += page.rows.length;
          for (const each of page.rows)
            if (each.table === MIGRATIONS_TABLE) applied.add(migrationOf(each));
            else if (each.table === "threads") there.add(each.key[0]);
          yield page;
        }
      };
      await fillDatabase(filename, besideFrom(noting(), beside));
      migrates = !isMigrated(applied);
      if (migrates) copyDatabase(filename, before);
      client.foundBeside(beside);
      fillFolder(directory, beside);
      fillOutbox(eventSinkFile(directory), beside);
    });
    const loadedMs = Math.round(performance.now() - from);
    if (migrates) {
      yield* Layer.build(
        MigrationsLayer.pipe(Layer.provide(SqliteClient.layer({ filename }))),
      ).pipe(Effect.scoped);
      yield* Effect.tryPromise(async () => {
        const migrated = migratedWrite(before, filename);
        removeDatabase(before);
        if (migrated !== undefined) await client.save(migrated);
      });
    }
    yield* Effect.logInfo("state loaded from its store").pipe(
      Effect.annotateLogs({
        rows: loadedRows,
        lateThreads: client.late.waiting.length,
        loadedMs,
        migratedMs: Math.round(performance.now() - from) - loadedMs,
      }),
    );
    const folder = yield* Effect.acquireRelease(
      Effect.sync(() => watchFolder(directory, (rows) => client.saveBeside(rows))),
      (watched) => Effect.sync(() => watched.close()),
    );
    return {
      filename,
      epoch: client.epoch,
      beside: (rows) => client.saveBeside(rows),
      ...(client.diedAt === undefined ? {} : { diedAt: client.diedAt }),
      settled: Effect.promise(() => {
        folder.look();
        return client.settled().catch(() => undefined);
      }),
      keep: {
        save: (rows) => client.save({ rows }),
        lost: (reason) => client.lose(reason),
        late: client.late,
      },
    };
  });

const configuredKeptDatabase = (
  directory: string,
  store: EndpointSetting,
  onLost: (reason: string) => void,
): Effect.Effect<KeptDatabase, unknown, Scope.Scope> =>
  store === ENDPOINT_UNUSABLE
    ? Effect.fail(new Error("GRAM_STORE_URL or its token can't be used"))
    : openKeptDatabase(directory, { url: store.url, token: () => bearerOf(store), onLost });

/** The state as it was taken from its store and put in the data folder; none without a store. */
export const KeptState = Context.Reference<KeptDatabase | undefined>("@gram/server/KeptState", {
  defaultValue: () => undefined,
});

export const keptStateLayer = (
  onLost: (reason: string) => void,
): Layer.Layer<never, unknown, ServerConfig> =>
  Layer.effect(
    KeptState,
    Effect.gen(function* () {
      const { dataDir, store } = yield* ServerConfig;
      return store === undefined
        ? undefined
        : yield* configuredKeptDatabase(dataDir, store, onLost);
    }),
  );
