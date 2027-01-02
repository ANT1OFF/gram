import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MigrationsLayer } from "./migrations.ts";
import { ThreadStore } from "./thread-store.ts";

/**
 * Create a new store from a closed, migrated database. No live connections or mutable
 * files are shared. Closing the last connection checkpoints the WAL. Refuse to overwrite
 * existing stores, including databases from the first half of a restart test.
 */
export const worldDatabaseSeeder = (directory?: string) => {
  let image: Uint8Array | undefined;
  const seed = directory && join(directory, "migrated.db");
  return (file: string) =>
    Effect.gen(function* () {
      if (!image && seed && existsSync(seed)) image = readFileSync(seed);
      const snapshot = image;
      writeFileSync(file, snapshot ?? "", { flag: "wx" });
      if (snapshot === undefined) {
        yield* Layer.build(ThreadStore.layerSqlite(file)).pipe(Effect.scoped, Effect.orDie);
        image = readFileSync(file);
        if (seed && !existsSync(seed)) {
          const staging = seed + "." + randomUUID();
          writeFileSync(staging, image, { flag: "wx" });
          renameSync(staging, seed);
        }
      }
    });
};

export const seedWorldDatabase = worldDatabaseSeeder(process.env["GRAM_CHECK_SEEDS"]);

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
