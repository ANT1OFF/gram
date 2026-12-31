import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { SqlClient } from "../platform/unstable.ts";
import type { KeptStoreOptions } from "./kept-client.ts";
import type { KeptRow, KeptWrite } from "./kept-rows.ts";
import { openKeptDatabase } from "./kept-store.ts";
import { ThreadStore } from "./thread-store.ts";

export const temporary = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-kept-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

const refusal = () => new Response("{}", { status: 409 });

interface Sent {
  readonly owner: string;
  readonly epoch: number;
  readonly number: number;
  readonly unfinished?: boolean;
  readonly cursor?: unknown;
  readonly apart?: boolean;
  readonly threads?: ReadonlyArray<string>;
  readonly write: KeptWrite;
}

/** A store in memory, speaking the protocol, that can lose an answer or refuse. */
export const ofThread = ({ table, key }: KeptRow) =>
  /^(?:closed_messages|messages|message_progress)$/.test(table) ? String(key[0]) : undefined;

export const memoryStore = () => {
  let schema: KeptWrite["schema"];
  const rows = new Map<string, KeptRow>();
  const before: Array<{
    readonly commits: number;
    readonly last: string;
    readonly schema: KeptWrite["schema"];
    readonly rows: ReadonlyMap<string, KeptRow>;
    readonly pieces: Array<KeptWrite>;
  }> = [];
  const state = {
    epoch: 0,
    commits: 0,
    owner: undefined as string | undefined,
    writes: [] as Array<KeptWrite>,
    pieces: [] as Array<KeptWrite>,
    last: "",
    loseAnswers: 0,
    /** Every answer is this status. */
    refuses: undefined as number | undefined,
    /** Each answer takes up to this long. */
    slowMs: 0,
    /** Knows no load without the messages. */
    isOlder: false,
    /** This many loads reach a process that is older. */
    olderAnswers: 0,
    /** Rows on a page of messages. */
    pageRows: 1_000,
    /** The page of messages from this row on can't be had. */
    breaksAt: undefined as number | undefined,
    /** The threads whose messages were asked for. */
    asked: [] as Array<string>,
    /** Goes back by two when this write arrives. */
    backAt: undefined as number | undefined,
  };
  const answer = (path: string, body: Sent): Response => {
    if (state.refuses !== undefined) return new Response("{}", { status: state.refuses });
    if (path === "/lease") {
      if (state.owner !== undefined && state.owner !== body.owner) return refusal();
      state.owner = body.owner;
      state.epoch += 1;
      return Response.json({ epoch: state.epoch, commits: state.commits });
    }
    if (path === "/load") {
      const kept = [...rows.values()].toSorted((a, b) => a.place - b.place);
      if (state.isOlder && (body.apart === true || body.threads !== undefined))
        return new Response("{}", { status: 400 });
      const { threads } = body;
      if (state.olderAnswers > 0 && (threads !== undefined || body.cursor !== undefined)) {
        state.olderAnswers -= 1;
        return new Response("{}", { status: 400 });
      }
      if (threads !== undefined) {
        if (body.cursor === undefined) state.asked.push(...threads);
        const found = kept
          .filter((row) => threads.includes(ofThread(row) ?? ""))
          .map((row) => ({ row, at: JSON.stringify([row.table, row.key]) }))
          .toSorted((one, two) => (one.at < two.at ? -1 : 1));
        const rest = found.filter(
          ({ at }) => body.cursor === undefined || at > String(body.cursor),
        );
        if (found.length - rest.length === state.breaksAt)
          return new Response("{}", { status: 503 });
        const page = rest.slice(0, state.pageRows);
        return Response.json({
          rows: page.map(({ row }) => row),
          ...(page.length < rest.length ? { next: page.at(-1)?.at } : {}),
        });
      }
      if (body.cursor === undefined)
        return Response.json({ ...(schema === undefined ? {} : { schema }), rows: [], next: 1 });
      if (body.apart !== true) return Response.json({ rows: kept });
      const messages = kept.filter((row) => ofThread(row) !== undefined);
      return Response.json({
        rows: kept.filter((row) => !messages.includes(row)),
        threads: [...new Set(messages.map(ofThread))].map((id) => {
          const own = messages.filter((row) => ofThread(row) === id);
          return {
            id,
            messages: own.length,
            closed: own.some(({ table }) => table === "closed_messages"),
            live: own.some(({ table }) => table !== "closed_messages"),
            open: own.some(({ row }) => typeof row?.["progress"] === "number"),
          };
        }),
      });
    }
    if (body.owner !== state.owner || body.epoch !== state.epoch) return refusal();
    if (path === "/lease/release") state.owner = undefined;
    if (path !== "/write") return Response.json({ commits: state.commits });
    if (body.number === state.commits)
      return Response.json({
        written: state.last === JSON.stringify(body.write) ? "already" : "changed",
      });
    if (body.number !== state.commits + 1) return Response.json({ written: "gap" });
    const { commits, last } = state;
    const was = { commits, last, schema, rows: new Map(rows), pieces: [...state.pieces] };
    before.push(was);
    state.commits += 1;
    state.last = JSON.stringify(body.write);
    if (body.unfinished === true) {
      state.pieces.push(body.write);
      return Response.json({ written: "applied" });
    }
    const pieces = [...state.pieces, body.write];
    const changed = pieces.find((piece) => piece.schema !== undefined)?.schema;
    const write = {
      ...(changed === undefined ? {} : { schema: changed }),
      rows: pieces.flatMap((piece) => piece.rows),
    };
    state.pieces = [];
    state.writes.push(write);
    schema = changed ?? schema;
    for (const row of write.rows) {
      const at = JSON.stringify([row.table, row.key]);
      if (row.row === null) rows.delete(at);
      else rows.set(at, row);
    }
    return Response.json({ written: "applied" });
  };
  const goBack = (writes: number) => {
    const was = before.splice(-writes)[0]!;
    Object.assign(state, { commits: was.commits, last: was.last, pieces: was.pieces });
    schema = was.schema;
    rows.clear();
    for (const [at, row] of was.rows) rows.set(at, row);
  };
  const fetched: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = JSON.parse(String(init?.body)) as Sent;
    if (path === "/write" && body.number === state.backAt) {
      state.backAt = undefined;
      goBack(2);
    }
    const slow = () => (state.slowMs === 0 ? undefined : setTimeout(Math.random() * state.slowMs));
    await slow();
    const response = answer(path, body);
    await slow();
    if (path === "/write" && state.loseAnswers > 0) {
      state.loseAnswers -= 1;
      throw new TypeError("connection reset");
    }
    return response;
  };
  return { state, fetch: fetched, rows, goBack };
};
export type MemoryStore = ReturnType<typeof memoryStore>;

export const start = (dir: string, store: MemoryStore, more: Partial<KeptStoreOptions> = {}) =>
  Effect.gen(function* () {
    const lost: Array<string> = [];
    const scope = yield* Scope.make();
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
    const kept = yield* openKeptDatabase(dir, {
      url: "https://store.example.test/",
      token: () => Promise.resolve(undefined),
      onLost: (reason) => lost.push(reason),
      fetch: store.fetch,
      patienceMs: 400,
      takeWithinMs: 200,
      ...more,
    }).pipe(Scope.provide(scope));
    const context = yield* Layer.buildWithScope(
      ThreadStore.layerSqlite(kept.filename, {
        checkpointOffLoop: true,
        writerOffLoop: true,
        keep: kept.keep,
      }),
      scope,
    );
    return {
      lost,
      file: kept.filename,
      kept,
      sql: Context.get(context, SqlClient.SqlClient),
      threads: Context.get(context, ThreadStore),
      stop: Scope.close(scope, Exit.void),
    };
  });

/** Every table of a database, its messages loaded. */
export const dumpOf = ({
  sql,
  file,
}: {
  readonly sql: SqlClient.SqlClient;
  readonly file: string;
}) => Effect.map(sql`SELECT count(*) FROM messages`, () => dump(file));

export const dump = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM pragma_table_list WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String(row["name"]))
      .filter((name) => name !== "threads_version" && !name.startsWith("sqlite_schema"));
    return Object.fromEntries(
      tables.map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
    );
  } finally {
    db.close();
  }
};

export const project = "INSERT INTO projects (id, root, name) VALUES ('p', '/work', 'work')";
export const thread = (id: string) =>
  `INSERT INTO threads (id, project_id, created_at, last_activity_at, thread_json)
     VALUES ('${id}', 'p', 1, 1, '{"id":"${id}","title":"About ${id}"}')`;
export const message = (id: string, seq: number, text: string) =>
  `INSERT INTO messages (thread_id, id, seq, role, message, rev) VALUES ('t', '${id}', ${seq}, 'user',
     '${JSON.stringify({ id, role: "user", parts: [{ type: "text", text }] })}', ${seq})`;

export const said = (text: string) => ({ type: "text" as const, text });

export const besideRows = (store: MemoryStore) =>
  [...store.rows.values()]
    .filter(({ table }) => table === "file" || table.startsWith("event_sink."))
    .map(({ table, key }) => `${table} ${key.join()}`)
    .toSorted();
export const sentEvent = (seq: number) =>
  ({ type: "message", at: 100_000 + seq, threadId: "t", data: { seq } }) as const;
export const metaRow = (id: string, value: string | null) => ({
  table: "event_sink.meta",
  key: [id],
  place: 0,
  row: value === null ? null : { value },
});

export const twoThreads = (store: MemoryStore) =>
  Effect.gen(function* () {
    const { sql, stop } = yield* start(yield* temporary, store);
    yield* sql.unsafe(project);
    for (const id of ["t", "u"]) yield* sql.unsafe(thread(id));
    yield* sql.unsafe(message("a", 1, "first words"));
    yield* sql.unsafe(message("b", 2, "second words"));
    yield* sql.unsafe(message("c", 1, "other words").replace("'t'", "'u'"));
    yield* stop;
  });
export const idsOf = (messages: ReadonlyArray<{ readonly id: string }>) =>
  messages.map(({ id }) => id);
