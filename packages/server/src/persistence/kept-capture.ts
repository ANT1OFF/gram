/**
 * For the writer worker (`writer-worker.ts`), which is source text: reads what a transaction has
 * changed from a SQLite session. `makeCapture(db, workedOut)` refuses a database with a table whose
 * changes a session would not see.
 */
export const CAPTURE_SOURCE = String.raw`
const makeCapture = (db, workedOut) => {
  const quoted = (name) => '"' + name.replaceAll('"', '""') + '"';
  const skipped = (table) =>
    table.startsWith("sqlite_") ||
    workedOut.tables.some((name) => table === name || table.startsWith(name + "_"));
  const tables = new Map();
  const readTables = () => {
    tables.clear();
    for (const { name, wr, type } of db.prepare("SELECT name, wr, type FROM pragma_table_list WHERE schema = 'main'").all()) {
      if (type !== "table" || skipped(name)) continue;
      const columns = db.prepare("SELECT name, pk FROM pragma_table_info(?)").all(name);
      const key = columns.map((column, at) => ({ ...column, at })).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
      if (key.length === 0) throw new Error("The table " + name + " has no primary key, so its changes can't be kept");
      const ignored = new Set(workedOut.columns[name] ?? []);
      tables.set(name, {
        key: key.map((column) => column.at),
        names: key.map((column) => column.name),
        ignored: new Set(columns.flatMap((column, at) => (ignored.has(column.name) ? [at] : []))),
        read: db.prepare(
          "SELECT " + (wr ? "0" : "rowid") + " AS place$, * FROM " + quoted(name) +
            " WHERE " + key.map((column) => quoted(column.name) + " = ?").join(" AND "),
        ),
      });
    }
  };
  readTables();
  const version = () => db.prepare("PRAGMA schema_version").get().schema_version;
  const started = version();
  let session;
  let earlier = [];
  const counts = new Map();
  const readCounts = () =>
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_sequence'").get() === undefined
      ? []
      : db.prepare("SELECT rowid AS place$, name, seq FROM sqlite_sequence").all();
  for (const { name, seq } of readCounts()) counts.set(name, seq);
  const changedKeys = function* (bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = new TextDecoder();
    let at = 0;
    let table;
    let width = 0;
    const varint = () => {
      let value = 0;
      for (let i = 0; i < 9; i += 1) {
        const byte = bytes[at++];
        value = value * 128 + (byte & 127);
        if (byte < 128) break;
      }
      return value;
    };
    const record = () => {
      const values = [];
      for (let i = 0; i < width; i += 1) {
        const type = bytes[at++];
        if (type === 0) values.push(undefined);
        else if (type === 5) values.push(null);
        else if (type === 1 || type === 2) {
          const from = at;
          at += 8;
          values.push(() => (type === 1 ? Number(view.getBigInt64(from)) : view.getFloat64(from)));
        } else {
          const size = varint();
          const from = at;
          at += size;
          values.push(() => text.decode(bytes.subarray(from, from + size)));
        }
      }
      return values;
    };
    while (at < bytes.length) {
      const op = bytes[at++];
      if (op === 0x54) {
        width = varint();
        at += width;
        const from = at;
        while (bytes[at] !== 0) at += 1;
        const name = text.decode(bytes.subarray(from, at));
        at += 1;
        table = { name, info: tables.get(name) };
        continue;
      }
      at += 1;
      const first = record();
      const second = op === 23 ? record() : undefined;
      if (table.info === undefined) {
        if (!skipped(table.name)) throw new Error("The table " + table.name + " is new, so its changes can't be kept");
        continue;
      }
      if (second !== undefined && second.every((value, i) => value === undefined || table.info.ignored.has(i))) continue;
      yield { table: table.name, info: table.info, key: table.info.key.map((i) => first[i]()) };
    }
  };
  return {
    begin: () => {
      session = db.createSession();
    },
    end: () => {
      session?.close();
      session = undefined;
      earlier = [];
    },
    // Runs work whose changes are not kept, between those before it and those after.
    unseen: (work) => {
      if (session === undefined) return work();
      earlier.push(...changedKeys(session.changeset()));
      session.close();
      session = undefined;
      try {
        work();
      } finally {
        session = db.createSession();
      }
    },
    open: () => session !== undefined,
    changes: () => {
      if (version() !== started) throw new Error("The database's tables changed while its rows are kept");
      const found = new Map();
      const add = (each) => found.set(JSON.stringify([each.table, each.key]), each);
      for (const { table, info, key } of [...earlier, ...changedKeys(session.changeset())]) {
        const held = info.read.get(...key);
        if (held === undefined) {
          add({ table, key, place: 0, row: null });
          continue;
        }
        const { place$, ...row } = held;
        for (const column in row)
          if (typeof row[column] === "object" && row[column] !== null)
            throw new Error("The table " + table + " holds bytes, which can't be kept");
        const now = info.names.map((name) => row[name]);
        // The same key to the table, which may take letters in either case, but not the same text.
        if (now.some((value, i) => value !== key[i])) add({ table, key, place: 0, row: null });
        add({ table, key: now, place: place$, row });
      }
      for (const { place$, name, seq } of readCounts()) {
        if (counts.get(name) === seq) continue;
        counts.set(name, seq);
        add({ table: "sqlite_sequence", key: [name], place: place$, row: { name, seq } });
      }
      return [...found.values()];
    },
  };
};
`;
