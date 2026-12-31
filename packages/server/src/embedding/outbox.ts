import { fieldsOf } from "@gram/contracts";
import type { SinkEvent } from "@gram/contracts/server";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { DatabaseSync as Database, SQLOutputValue } from "node:sqlite";
import { OUTBOX_KIND } from "../persistence/kept-beside.ts";
import { type KeptRow, removeDatabase } from "../persistence/kept-rows.ts";

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `require` is untyped; node:sqlite is the module its declarations describe
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: typeof Database;
};

type Row = Record<string, SQLOutputValue> | undefined;
const textOf = (row: Row, column: string): string | undefined => {
  const value = row?.[column];
  return typeof value === "string" ? value : undefined;
};
const numberOf = (row: Row, column: string): number | undefined => {
  const value = row?.[column];
  return typeof value === "number" ? value : undefined;
};
const eventOf = (row: Row): SinkEvent =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the outbox stores only the SinkEvents it serialised itself
  JSON.parse(textOf(row, "body") ?? "null") as SinkEvent;

const isUsage = (type: string) => type === "usage" || type === "sideChat.usage";

/** `event` with nothing `threadId` said: itself when it says nothing of the thread. */
export const withoutThread = <E extends Omit<SinkEvent, "seq" | "at">>(
  event: E,
  threadId: string,
): E => {
  if (isUsage(event.type)) return event;
  if (event.threadId === threadId)
    return { ...event, type: "thread.removed", data: { id: threadId } };
  const threads = event.type === "sink.started" ? event.data["threads"] : undefined;
  if (!Array.isArray(threads)) return event;
  const others = threads.filter((thread: unknown) => fieldsOf(thread).get("id") !== threadId);
  return others.length === threads.length
    ? event
    : { ...event, data: { ...event.data, threads: others } };
};

/** An event as it is recorded; the outbox gives it its `seq`. */
export type SinkEventInput = Omit<SinkEvent, "seq">;

/**
 * How many events the receiver has confirmed are kept, so its ack can fall back that far (it lost
 * its newest writes) and still be answered from here.
 */
export const OUTBOX_KEEPS_CONFIRMED = 10_000;

export interface Outbox {
  /** The source id events are sent under. */
  readonly source: () => string;
  /** Records events in order, returning the last one's `seq`. */
  readonly append: (events: ReadonlyArray<SinkEventInput>) => number;
  /** The highest `seq` recorded; 0 with none. */
  readonly last: () => number;
  /** The highest `seq` the receiver has confirmed; 0 with none. */
  readonly confirmed: () => number;
  /**
   * Up to `limit` events after `seq`, lowest first, and with `maxBytes` no more than that many of
   * JSON, though always one.
   */
  readonly after: (seq: number, limit: number, maxBytes?: number) => ReadonlyArray<SinkEvent>;
  /**
   * Takes the receiver's ack. `true` when sending can go on from `ack + 1`; `false` when the
   * receiver asks for events no longer kept (or claims ones never recorded), which only `restart`
   * can answer.
   */
  readonly confirm: (ack: number) => boolean;
  /**
   * A new source at 1, dropping what the old one hadn't sent: for when `confirm` says `false`, or
   * the backlog is given up. What it does for the messages the receiver is then without is
   * `forget`'s to say: `"unsent"` puts each thread that had a `message` unsent back on the
   * backfill from the first of those (the receiver holds everything confirmed, so nothing else
   * is owed); `"all"` forgets the backfill was ever planned, for a receiver that says it no
   * longer holds what was confirmed.
   */
  readonly restart: (forget: "unsent" | "all") => void;
  /** Whether the backfill was ever planned for this receiver. */
  readonly backfillPlanned: () => boolean;
  /**
   * Plans it: `threadIds` in the order they are to be sent, each from its first message, in events
   * of at most `messageBytes`.
   */
  readonly planBackfill: (threadIds: ReadonlyArray<string>, messageBytes: number) => void;
  /**
   * The most a `message` event could be when messages were last sent. Absent where it was never
   * said, or an older server, which doesn't know of it, has recorded events since.
   */
  readonly messageBytes: () => number | undefined;
  /**
   * An event may be `messageBytes` from now on. With `cutAt`, the most it could be before, each of
   * `threadIds` goes on the backfill for the messages that were cut to fit that.
   */
  readonly setMessageBytes: (
    messageBytes: number,
    cutAt?: { readonly bytes: number; readonly threadIds: ReadonlyArray<string> },
  ) => void;
  /**
   * The thread to send next and the place in it (a message's `seq`) sent up to; none when done.
   * With `cutAt`, only its messages that an event of that many bytes was too small for are owed.
   */
  readonly backfillNext: () =>
    | { readonly threadId: string; readonly afterSeq: number; readonly cutAt?: number }
    | undefined;
  /**
   * Records `events`, a thread's next messages, and in the same transaction moves the thread's
   * place to `afterSeq`, or with `"done"` takes the thread off: what is recorded is never read
   * for again, and what isn't recorded is.
   */
  readonly appendBackfill: (
    threadId: string,
    events: ReadonlyArray<SinkEventInput>,
    afterSeq: number | "done",
  ) => void;
  /**
   * Who started each thread, kept here because nothing else the sink reads says so after a
   * restart. `undefined` forgets a thread's.
   */
  readonly setCreator: (threadId: string, person: string | undefined) => void;
  readonly creators: () => Map<string, string>;
  /**
   * Drops what is kept of a thread that is deleted: who started it, its place on the backfill and
   * what its events say. Each keeps its `seq` as a `thread.removed`, for a receiver that asks for
   * it again, and what the thread used stays.
   */
  readonly forget: (threadId: string) => void;
  /**
   * After a process that died without closing its kept outbox (`cutOff`): `threads` that moved
   * around its last event go on the backfill, from the last message it recorded of each.
   */
  readonly cutOff: boolean;
  readonly queueRecent: (
    threads: ReadonlyArray<{ readonly id: string; readonly lastActivityAt: number }>,
  ) => void;
  readonly close: () => void;
}

const TABLE_KEYS = {
  meta: "key",
  events: "seq",
  creators: "thread_id",
  backfill: "position",
} as const;
const isOutboxTable = (name: string): name is keyof typeof TABLE_KEYS =>
  Object.hasOwn(TABLE_KEYS, name);

/** The file the sink's outbox is kept in, beside the server's database. */
export const eventSinkFile = (dataDir: string): string => join(dataDir, "event-sink.db");

const RECENT_THREADS = 50;
const RECENT_MS = 10_000;
const recentOf = (text: string | undefined) => {
  const fields = fieldsOf(text === undefined ? undefined : JSON.parse(text));
  const at = fields.get("at");
  return {
    at: typeof at === "number" ? at : 0,
    seqs: new Map(
      [...fieldsOf(fields.get("seqs"))].flatMap(([id, seq]) =>
        typeof seq === "number" ? [[id, seq] as const] : [],
      ),
    ),
  };
};

const columnsOf = (row: object): NonNullable<KeptRow["row"]> => {
  const columns: Record<string, string | number | null> = {};
  for (const [column, value] of Object.entries(row))
    columns[column] = typeof value === "string" || typeof value === "number" ? value : null;
  return columns;
};

const withMessageAsItsPlace = (body: string): string => {
  const event = fieldsOf(JSON.parse(body));
  if (event.get("type") !== "message") return body;
  const seq = fieldsOf(event.get("data")).get("seq");
  if (typeof event.get("threadId") !== "string" || typeof seq !== "number") return body;
  return JSON.stringify({
    type: "message",
    at: event.get("at"),
    threadId: event.get("threadId"),
    data: { seq },
  });
};

const owedMessage = ({ type, threadId, data }: SinkEvent) =>
  type === "message" &&
  threadId !== undefined &&
  data["message"] === undefined &&
  typeof data["seq"] === "number"
    ? { threadId, seq: data["seq"] }
    : undefined;

const watchTables = (db: Database, changed: (rows: ReadonlyArray<KeptRow>) => void) => {
  db.exec("CREATE TEMP TABLE touched (name TEXT NOT NULL, key ANY)");
  for (const [table, key] of Object.entries(TABLE_KEYS))
    for (const [on, row] of [
      ["INSERT", "NEW"],
      ["UPDATE", "NEW"],
      ["DELETE", "OLD"],
    ])
      db.exec(`CREATE TEMP TRIGGER touched_${table}_${on} AFTER ${on} ON main.${table}
        BEGIN INSERT INTO touched VALUES ('${table}', ${row}.${key}); END`);
  const touched = db.prepare("SELECT DISTINCT name, key FROM touched");
  const reads = new Map(
    Object.entries(TABLE_KEYS).map(([table, key]) => [
      table,
      db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`),
    ]),
  );
  return () => {
    const rows = touched.all().flatMap(({ name, key }): Array<KeptRow> => {
      if (typeof key !== "string" && typeof key !== "number") return [];
      const row = reads.get(String(name))?.get(key);
      const body = name === "events" ? textOf(row, "body") : undefined;
      return [
        {
          table: `${OUTBOX_KIND}${String(name)}`,
          key: [key],
          place: 0,
          row:
            row === undefined
              ? null
              : {
                  ...columnsOf(row),
                  ...(body === undefined ? {} : { body: withMessageAsItsPlace(body) }),
                },
        },
      ];
    });
    if (rows.length === 0) return;
    db.exec("DELETE FROM touched");
    changed(rows);
  };
};

/** Makes the outbox at `file` afresh of the rows that were kept of it. */
export const fillOutbox = (file: string, rows: ReadonlyArray<KeptRow>): void => {
  removeDatabase(file);
  const db = new DatabaseSync(file);
  try {
    db.exec(TABLES);
    db.exec("BEGIN");
    for (const { table, row } of rows) {
      const name = table.slice(OUTBOX_KIND.length);
      if (row === null || !table.startsWith(OUTBOX_KIND) || !isOutboxTable(name)) continue;
      const columns = Object.keys(row).map((column) => `"${column.replaceAll('"', '""')}"`);
      db.prepare(
        `INSERT INTO ${name} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      ).run(...Object.values(row));
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
};

export interface OutboxOptions {
  readonly keepsConfirmed?: number | undefined;
  /**
   * Told of every row that changed, for an outbox whose rows are kept elsewhere. A process that
   * died may have sent events that never got there, so each opening is a new source, which goes on
   * with what wasn't confirmed.
   */
  readonly changed?: ((rows: ReadonlyArray<KeptRow>) => void) | undefined;
}

const TABLES = `
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS creators (thread_id TEXT PRIMARY KEY, person TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS backfill (position INTEGER PRIMARY KEY, thread_id TEXT NOT NULL UNIQUE, after_seq INTEGER NOT NULL, cut_at INTEGER) STRICT;
`;

/** Opens (and makes) the outbox at `file`; `:memory:` for one that goes with the process. */
export const openOutbox = (file: string, { changed, ...options }: OutboxOptions = {}): Outbox => {
  const keepsConfirmed =
    options.keepsConfirmed ?? (changed === undefined ? OUTBOX_KEEPS_CONFIRMED : 0);
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    ${TABLES}
  `);
  if (
    !db
      .prepare("PRAGMA table_info(backfill)")
      .all()
      .some((column) => column["name"] === "cut_at")
  )
    db.exec("ALTER TABLE backfill ADD COLUMN cut_at INTEGER");
  const tell = changed === undefined ? () => {} : watchTables(db, changed);
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  );
  const insert = db.prepare("INSERT INTO events (seq, at, body) VALUES (?, ?, ?)");
  const select = db.prepare("SELECT seq, body FROM events WHERE seq > ? ORDER BY seq LIMIT ?");
  const oldest = db.prepare("SELECT MIN(seq) AS seq FROM events");
  const prune = db.prepare("DELETE FROM events WHERE seq <= ?");
  const clear = db.prepare("DELETE FROM events");
  const putCreator = db.prepare(
    "INSERT INTO creators (thread_id, person) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET person = excluded.person",
  );
  const dropCreator = db.prepare("DELETE FROM creators WHERE thread_id = ?");
  const naming = db.prepare("SELECT seq FROM events WHERE instr(body, ?) > 0 ORDER BY seq");
  const rewrite = db.prepare("UPDATE events SET body = ? WHERE seq = ?");
  const allCreators = db.prepare("SELECT thread_id, person FROM creators");
  const dropMeta = db.prepare("DELETE FROM meta WHERE key = ?");
  const queueBackfill = db.prepare(
    `INSERT INTO backfill (position, thread_id, after_seq)
       VALUES ((SELECT COALESCE(MAX(position), 0) + 1 FROM backfill), ?, ?)
       ON CONFLICT (thread_id) DO UPDATE SET after_seq = MIN(after_seq, excluded.after_seq), cut_at = NULL`,
  );
  const queueCut = db.prepare(
    `INSERT INTO backfill (position, thread_id, after_seq, cut_at)
       VALUES ((SELECT COALESCE(MAX(position), 0) + 1 FROM backfill), ?, 0, ?)
       ON CONFLICT (thread_id) DO UPDATE SET after_seq = 0, cut_at = MIN(cut_at, excluded.cut_at)`,
  );
  const nextBackfill = db.prepare(
    "SELECT thread_id, after_seq, cut_at FROM backfill ORDER BY position LIMIT 1",
  );
  const moveBackfill = db.prepare("UPDATE backfill SET after_seq = ? WHERE thread_id = ?");
  const dropBackfill = db.prepare("DELETE FROM backfill WHERE thread_id = ?");
  const clearBackfill = db.prepare("DELETE FROM backfill");
  const unsentMessages = db.prepare(
    `SELECT json_extract(body, '$.threadId') AS thread_id, MIN(json_extract(body, '$.data.seq')) AS first
       FROM events
       WHERE seq > ? AND json_extract(body, '$.type') = 'message'
       GROUP BY thread_id ORDER BY MIN(events.seq)`,
  );

  const read = (key: string): string | undefined => textOf(getMeta.get(key), "value");
  const number = (key: string): number => Number(read(key) ?? 0);
  const transaction = <A>(body: () => A): A => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      db.exec("COMMIT");
      tell();
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const place = () => `${read("source")}:${read("last")}`;
  const saysMessageBytes = () => read("messageBytesAt") === place();
  const begin = () => {
    const known = saysMessageBytes();
    setMeta.run("source", randomUUID());
    setMeta.run("last", "0");
    setMeta.run("confirmed", "0");
    if (known) setMeta.run("messageBytesAt", place());
  };
  if (read("source") === undefined) transaction(begin);

  const noteRecent = (events: ReadonlyArray<SinkEventInput>) => {
    const at = events.at(-1)?.at;
    if (changed === undefined || at === undefined) return;
    const { seqs } = recentOf(read("recent"));
    for (const { type, threadId, data } of events) {
      const seq = data["seq"];
      if (type !== "message" || threadId === undefined || typeof seq !== "number") continue;
      seqs.delete(threadId);
      seqs.set(threadId, seq);
    }
    const kept = [...seqs].slice(-RECENT_THREADS);
    setMeta.run("recent", JSON.stringify({ at, seqs: Object.fromEntries(kept) }));
  };
  const append = (events: ReadonlyArray<SinkEventInput>): number => {
    let seq = number("last");
    for (const event of events) {
      seq++;
      insert.run(seq, event.at, JSON.stringify({ ...event, seq } satisfies SinkEvent));
    }
    noteRecent(events);
    const known = saysMessageBytes();
    setMeta.run("last", String(seq));
    if (known) setMeta.run("messageBytesAt", place());
    return seq;
  };

  const cutOff = changed !== undefined && read("open") === "1";
  if (changed !== undefined)
    transaction(() => {
      const unsent = select.all(number("confirmed"), number("last")).map(eventOf);
      clear.run();
      begin();
      append(unsent.filter((event) => owedMessage(event) === undefined));
      for (const owed of unsent.map(owedMessage))
        if (owed !== undefined) queueBackfill.run(owed.threadId, Math.max(0, owed.seq - 1));
      setMeta.run("open", "1");
    });

  return {
    source: () => read("source")!,
    append: (events) => transaction(() => append(events)),
    last: () => number("last"),
    confirmed: () => number("confirmed"),
    after: (seq, limit, maxBytes = Number.POSITIVE_INFINITY) => {
      const events: Array<SinkEvent> = [];
      let bytes = 0;
      for (const row of select.iterate(seq, limit)) {
        bytes += textOf(row, "body")?.length ?? 0;
        if (events.length > 0 && bytes > maxBytes) break;
        events.push(eventOf(row));
      }
      return events;
    },
    confirm: (ack) =>
      transaction(() => {
        if (!Number.isInteger(ack) || ack < 0 || ack > number("last")) return false;
        const kept = numberOf(oldest.get(), "seq") ?? null;
        if (ack < number("last") && (kept === null || kept > ack + 1)) return false;
        setMeta.run("confirmed", String(ack));
        prune.run(ack - keepsConfirmed);
        return true;
      }),
    restart: (forget) =>
      transaction(() => {
        if (forget === "all") {
          clearBackfill.run();
          dropMeta.run("backfill");
        } else {
          for (const row of unsentMessages.all(number("confirmed"))) {
            const threadId = textOf(row, "thread_id");
            if (threadId === undefined) continue;
            const first = numberOf(row, "first");
            queueBackfill.run(threadId, first === undefined ? 0 : Math.max(0, first - 1));
          }
        }
        clear.run();
        begin();
      }),
    backfillPlanned: () => read("backfill") !== undefined,
    planBackfill: (threadIds, messageBytes) =>
      transaction(() => {
        for (const threadId of threadIds) queueBackfill.run(threadId, 0);
        setMeta.run("backfill", "planned");
        setMeta.run("messageBytes", String(messageBytes));
        setMeta.run("messageBytesAt", place());
      }),
    messageBytes: () => {
      const said = read("messageBytes");
      return said === undefined || !saysMessageBytes() ? undefined : Number(said);
    },
    setMessageBytes: (messageBytes, cutAt) =>
      transaction(() => {
        for (const threadId of cutAt?.threadIds ?? []) queueCut.run(threadId, cutAt!.bytes);
        setMeta.run("messageBytes", String(messageBytes));
        setMeta.run("messageBytesAt", place());
      }),
    backfillNext: () => {
      const row = nextBackfill.get();
      const threadId = textOf(row, "thread_id");
      const afterSeq = numberOf(row, "after_seq");
      const cutAt = numberOf(row, "cut_at");
      return threadId === undefined || afterSeq === undefined
        ? undefined
        : { threadId, afterSeq, ...(cutAt === undefined ? {} : { cutAt }) };
    },
    appendBackfill: (threadId, events, afterSeq) =>
      transaction(() => {
        append(events);
        if (afterSeq === "done") dropBackfill.run(threadId);
        else moveBackfill.run(afterSeq, threadId);
      }),
    setCreator: (threadId, person) => {
      if (person === undefined) dropCreator.run(threadId);
      else putCreator.run(threadId, person);
      tell();
    },
    creators: () =>
      new Map(
        allCreators.all().flatMap((row) => {
          const threadId = textOf(row, "thread_id");
          const person = textOf(row, "person");
          return threadId === undefined || person === undefined
            ? []
            : [[threadId, person] as const];
        }),
      ),
    forget: (threadId) =>
      transaction(() => {
        for (const { seq } of naming.all(JSON.stringify(threadId))) {
          const event = eventOf(select.get(Number(seq) - 1, 1));
          const told = withoutThread(event, threadId);
          if (told !== event) rewrite.run(JSON.stringify(told), event.seq);
        }
        dropCreator.run(threadId);
        dropBackfill.run(threadId);
      }),
    cutOff,
    queueRecent: (threads) =>
      transaction(() => {
        const { at, seqs } = recentOf(read("recent"));
        for (const { id, lastActivityAt } of threads)
          if (lastActivityAt >= at - RECENT_MS)
            queueBackfill.run(id, Math.max(0, (seqs.get(id) ?? 0) - 1));
      }),
    close: () => {
      if (changed !== undefined) transaction(() => setMeta.run("open", "0"));
      db.close();
    },
  };
};
