import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MigrationsLayer } from "./migrations.ts";
import { ThreadStore } from "./thread-store.ts";

let image: Uint8Array | undefined;

/**
 * Create a new store from a closed, migrated database. No live connections or mutable
 * files are shared. Closing the last connection checkpoints the WAL. Refuse to overwrite
 * existing stores, including databases from the first half of a restart test.
 */
export const seedWorldDatabase = (file: string) =>
  Effect.gen(function* () {
    const snapshot = image;
    writeFileSync(file, snapshot ?? "", { flag: "wx" });
    if (snapshot === undefined) {
      yield* Layer.build(ThreadStore.layerSqlite(file)).pipe(Effect.scoped, Effect.orDie);
      image = readFileSync(file);
    }
  });

export const clonedTestDatabase = Effect.gen(function* () {
  const dir = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-thread-"))),
    (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
  );
  const file = join(dir, "gram.db");
  yield* seedWorldDatabase(file);
  return file;
});

export const clonedTestStore = Layer.unwrap(
  Effect.map(clonedTestDatabase, (file) => ThreadStore.layerSqlite(file)),
);

export const clonedTestSqlite = Layer.unwrap(
  Effect.map(clonedTestDatabase, (filename) =>
    MigrationsLayer.pipe(Layer.provideMerge(SqliteClient.layer({ filename }))),
  ),
);
