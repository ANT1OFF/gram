import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WORKED_OUT_TABLES, fillDatabase, migratedWrite } from "./kept-rows.ts";
import { migrations, migratorOptions } from "./migrations.ts";

const names = Object.keys(migrations);
const migrated = (filename: string, last = names.length) =>
  Layer.build(
    SqliteMigrator.layer(
      migratorOptions(Object.fromEntries(Object.entries(migrations).slice(0, last))),
    ).pipe(Layer.provide(SqliteClient.layer({ filename }))),
  ).pipe(Effect.scoped);

const isOwn = (name: string) =>
  !/^(?:sqlite_|schema_migrations$)/.test(name) &&
  !WORKED_OUT_TABLES.some((table) => name === table || name.startsWith(`${table}_`));

const tablesOf = (db: DatabaseSync) =>
  db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all()
    .map(({ name }) => String(name));

/** A row in every table, whatever its columns are at that version. */
const fill = (file: string) => {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  for (const table of tablesOf(db).filter(isOwn)) {
    const columns = db.prepare("SELECT name, type FROM pragma_table_info(?)").all(table);
    const values = columns.map(({ name, type }) =>
      type === "TEXT"
        ? /^(?:data|thread_json|message|request|item|input|launch|usage)$/.test(String(name))
          ? '{"id":"x","title":"About x","parts":[{"type":"text","text":"words"}]}'
          : "x"
        : 0,
    );
    db.prepare(
      `INSERT OR REPLACE INTO ${table} (${columns.map(({ name }) => `"${String(name)}"`).join()})
         VALUES (${columns.map(() => "?").join()})`,
    ).run(...values);
  }
  db.close();
};

/** Every table's rows, and what is made of them, without a migration's times and chance. */
const held = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = tablesOf(db)
    .filter((name) => !["threads_version", "schema_migrations"].includes(name))
    .map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]);
  db.close();
  return JSON.parse(
    JSON.stringify(rows).replaceAll(/\b1[789]\d{11}\b|(?<=")[0-9A-F]{32}(?=")/g, "0"),
  ) as unknown;
};

const pages = async function* (...writes: ReadonlyArray<ReturnType<typeof migratedWrite>>) {
  for (const write of writes) if (write !== undefined) yield write;
};

describe("a database that was kept at an older version", () => {
  it.live.each(names.map((name, index) => [name, index + 1] as const))(
    "opens as if it had been migrated where it was: %s",
    ([, version]) =>
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-versions-"))),
          (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
        );
        const at = (name: string) => join(dir, `${name}.db`);
        new DatabaseSync(at("none")).close();
        yield* migrated(at("old"), version);
        fill(at("old"));
        const kept = migratedWrite(at("none"), at("old"));
        yield* Effect.promise(() => fillDatabase(at("filled"), pages(kept)));
        copyFileSync(at("filled"), at("before"));
        yield* migrated(at("filled"));
        yield* migrated(at("old"));
        expect(held(at("filled"))).toEqual(held(at("old")));

        const rows = new Map(
          kept?.rows.map((row) => [JSON.stringify([row.table, row.key]), row] as const),
        );
        const changed = migratedWrite(at("before"), at("filled"));
        for (const row of changed?.rows ?? []) {
          const key = JSON.stringify([row.table, row.key]);
          if (row.row === null) expect(rows.delete(key), key).toBe(true);
          else rows.set(key, row);
        }
        const schema = changed?.schema ?? kept?.schema ?? [];
        yield* Effect.promise(() =>
          fillDatabase(at("again"), pages({ schema, rows: [...rows.values()] })),
        );
        expect(held(at("again"))).toEqual(held(at("old")));
      }).pipe(Effect.scoped),
  );
});
