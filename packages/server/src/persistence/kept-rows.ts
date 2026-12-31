import { copyFileSync, existsSync, rmSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** A row as it now is, or `null` where it is gone. */
export interface KeptRow {
  readonly table: string;
  /** Its primary key's values, in the key's order. */
  readonly key: ReadonlyArray<string | number | null>;
  /** Its rowid, or 0 where the table has none or any will do. */
  readonly place: number;
  readonly row: Readonly<Record<string, string | number | null>> | null;
}

export interface KeptSchemaRow {
  readonly type: string;
  readonly name: string;
  readonly sql: string;
}

/** What one transaction changed; the whole schema too when that did. */
export interface KeptWrite {
  readonly schema?: ReadonlyArray<KeptSchemaRow>;
  readonly rows: ReadonlyArray<KeptRow>;
}

/** Tables worked out again from the rest, or from the shared folders' own copy, with the tables their search indexes keep beside them. */
export const WORKED_OUT_TABLES = [
  "message_parts",
  "message_search",
  "thread_title_search",
  "threads_version",
  "shared_log",
  "shared_reads",
] as const;

/** Columns whose change alone is not a change of the row. */
export const WORKED_OUT_COLUMNS: Readonly<Record<string, ReadonlyArray<string>>> = {
  messages: ["usage_metadata", "search_pending"],
  closed_messages: ["usage_metadata", "search_pending"],
};

const isWorkedOut = (table: string) =>
  WORKED_OUT_TABLES.some((name) => table === name || table.startsWith(`${name}_`));

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

const openPlain = (file: string) =>
  new DatabaseSync(file, { enableForeignKeyConstraints: false, timeout: 5_000 });

const schemaOf = (db: DatabaseSync): ReadonlyArray<KeptSchemaRow> => {
  const rows = db
    .prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid")
    .all()
    .map((row) => ({
      type: String(row["type"]),
      name: String(row["name"]),
      sql: String(row["sql"]),
    }));
  const virtual = rows.filter((row) => /^CREATE VIRTUAL TABLE/i.test(row.sql));
  return rows.filter(
    (row) =>
      !row.name.startsWith("sqlite_") &&
      !virtual.some(({ name }) => row.name.startsWith(`${name}_`)),
  );
};

const keyOf = (db: DatabaseSync, table: string, from = "main"): ReadonlyArray<string> =>
  db
    .prepare("SELECT name FROM pragma_table_info(?, ?) WHERE pk > 0 ORDER BY pk")
    .all(table, from)
    .map((row) => String(row["name"]));

const columnsOf = (db: DatabaseSync, table: string, from: string): string =>
  JSON.stringify(db.prepare("SELECT name FROM pragma_table_info(?, ?)").all(table, from));

const keptValue = (value: unknown): string | number | null => {
  if (typeof value === "string" || typeof value === "number" || value === null) return value;
  throw new Error("Only text and numbers can be kept");
};

/**
 * What differs between a database before and after it was migrated, as one write. Every row of a
 * table whose columns changed is in it.
 */
export const migratedWrite = (before: string, after: string): KeptWrite | undefined => {
  const db = openPlain(after);
  try {
    db.prepare("ATTACH ? AS old").run(before);
    const schema = schemaOf(db);
    const rows: Array<KeptRow> = [];
    const tables = (from: string) =>
      db
        .prepare(
          `SELECT name FROM ${from}.sqlite_schema WHERE type = 'table'
             AND (name NOT LIKE 'sqlite\\_%' ESCAPE '\\' OR name = 'sqlite_sequence')`,
        )
        .all()
        .map((row) => String(row["name"]))
        .filter((name) => !isWorkedOut(name));
    const [now, was] = [tables("main"), tables("old")];
    for (const table of now) {
      const key = table === "sqlite_sequence" ? ["name"] : keyOf(db, table);
      const name = quoted(table);
      const place =
        db.prepare("SELECT wr FROM pragma_table_list(?) WHERE schema = 'main'").get(table)?.[
          "wr"
        ] === 1
          ? "0"
          : "rowid";
      const all = (from: string) => `SELECT ${place} AS place$, * FROM ${from}.${name}`;
      const same =
        was.includes(table) && columnsOf(db, table, "main") === columnsOf(db, table, "old");
      const changed = same ? `${all("main")} EXCEPT ${all("old")}` : all("main");
      for (const { place$, ...found } of db.prepare(changed).iterate()) {
        const row = Object.fromEntries(
          Object.entries(found).map(([column, value]) => [column, keptValue(value)]),
        );
        rows.push({
          table,
          key: key.map((column) => row[column] ?? null),
          place: Number(place$),
          row,
        });
      }
    }
    for (const table of was) {
      const key = table === "sqlite_sequence" ? ["name"] : keyOf(db, table, "old");
      const names = key.map(quoted).join(", ");
      const all = (from: string) => `SELECT ${names} FROM ${from}.${quoted(table)}`;
      const gone = now.includes(table) ? `${all("old")} EXCEPT ${all("main")}` : all("old");
      for (const found of db.prepare(gone).iterate())
        rows.push({ table, key: Object.values(found).map(keptValue), place: 0, row: null });
    }
    const schemaBefore = db
      .prepare("SELECT type, name, sql FROM old.sqlite_schema WHERE sql IS NOT NULL")
      .all()
      .map((row) => JSON.stringify([row["type"], row["name"], row["sql"]]));
    const known = new Set(schemaBefore);
    const count = db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE sql IS NOT NULL").get();
    const unchanged =
      count?.["n"] === known.size &&
      schema.every(({ type, name, sql }) => known.has(JSON.stringify([type, name, sql])));
    if (unchanged && rows.length === 0) return undefined;
    return { ...(unchanged ? {} : { schema }), rows };
  } finally {
    db.close();
  }
};

/** Removes a database file and what SQLite keeps beside it. */
export const removeDatabase = (file: string): void => {
  for (const end of ["", "-wal", "-shm", "-journal"]) rmSync(`${file}${end}`, { force: true });
};

/** A copy of a closed database, in place of an earlier copy. */
export const copyDatabase = (from: string, to: string): void => {
  removeDatabase(to);
  if (existsSync(`${from}-wal`)) throw new Error("The database to copy is still open");
  copyFileSync(from, to);
};

const bound = (value: string | number | null): SQLInputValue =>
  typeof value === "number" && Number.isInteger(value) ? BigInt(value) : value;

/**
 * Makes a new database at `file` of kept pages: the schema in the first, its rows after. The schema
 * may be an older one, from before a thread's `data` became `thread_json`. A row that
 * was deleted and put back alike has moved without being kept again, so its rowid may be another
 * row's by now: it then gets a new one.
 */
export const fillDatabase = async (
  file: string,
  pages: AsyncIterable<KeptWrite>,
): Promise<void> => {
  removeDatabase(file);
  const db = openPlain(file);
  try {
    db.exec("PRAGMA synchronous = OFF; BEGIN");
    let schema: ReadonlyArray<KeptSchemaRow> = [];
    const placed = new Map<string, boolean>();
    const sequences: Array<KeptRow> = [];
    const inserts = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
    const places = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
    const isTaken = (table: string, place: number): boolean => {
      let at = places.get(table);
      if (at === undefined) {
        at = db.prepare(`SELECT 1 FROM ${quoted(table)} WHERE rowid = ?`);
        places.set(table, at);
      }
      return at.get(BigInt(place)) !== undefined;
    };
    for await (const page of pages) {
      if (page.schema !== undefined) {
        schema = page.schema;
        for (const { type, sql } of schema) if (type === "table") db.exec(sql);
        for (const { name, wr } of db.prepare("SELECT name, wr FROM pragma_table_list").all())
          placed.set(String(name), wr === 0);
      }
      for (const each of page.rows) {
        if (each.row === null) continue;
        if (each.table === "sqlite_sequence") {
          sequences.push(each);
          continue;
        }
        const columns = Object.keys(each.row);
        const hasRowid = placed.get(each.table);
        if (hasRowid === undefined) throw new Error(`Rows were kept of no table: ${each.table}`);
        const withRowid = hasRowid && each.place !== 0 && !isTaken(each.table, each.place);
        const at = JSON.stringify([each.table, withRowid, columns]);
        let insert = inserts.get(at);
        if (insert === undefined) {
          const names = [...(withRowid ? ["rowid"] : []), ...columns.map(quoted)];
          insert = db.prepare(
            `INSERT INTO ${quoted(each.table)} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
          );
          inserts.set(at, insert);
        }
        insert.run(
          ...(withRowid ? [BigInt(each.place)] : []),
          ...Object.values(each.row).map(bound),
        );
      }
    }
    if (sequences.length > 0) db.exec("DELETE FROM sqlite_sequence");
    for (const { place, row } of sequences)
      db.prepare("INSERT INTO sqlite_sequence (rowid, name, seq) VALUES (?, ?, ?)").run(
        BigInt(place),
        row?.["name"] ?? null,
        bound(row?.["seq"] ?? 0),
      );
    for (const { type, sql } of schema) if (type !== "table") db.exec(sql);
    if (placed.has("threads_version"))
      db.exec("INSERT INTO threads_version (id, token) VALUES (0, randomblob(16))");
    const [document] = db
      .prepare(
        "SELECT name FROM pragma_table_info('threads') WHERE name IN ('thread_json', 'data')",
      )
      .all()
      .map(({ name }) => quoted(String(name)));
    if (document !== undefined) db.exec(`UPDATE threads SET ${document} = ${document}`);
    for (const table of ["messages", "closed_messages"])
      if (placed.has(table)) db.exec(`UPDATE ${table} SET message = message`);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
};
