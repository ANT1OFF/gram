import { describe, expect, it, vi } from "@effect/vitest";
import { type Thread, ThreadId } from "@gram/contracts";
import { CAN_WAIT_HEADER } from "@gram/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { inspect } from "node:util";
import { eventSinkFile, openOutbox } from "../embedding/outbox.ts";
import { fileNonceStore } from "../host/dial-nonces-file.ts";
import { SqlClient } from "../platform/unstable.ts";
import { continuationBudgetAt } from "../runtime/continuation-budget.ts";
import { durableCommit } from "./durable-commit.ts";
import { type KeptRow, migratedWrite } from "./kept-rows.ts";
import * as WriterWorker from "./writer-worker.ts";
import {
  temporary,
  memoryStore,
  start,
  dumpOf,
  dump,
  project,
  thread,
  message,
  said,
  besideRows,
  sentEvent,
  metaRow,
} from "./kept-store.testing.ts";

describe("a database whose store is elsewhere", () => {
  it.live("starts anew from the store with everything it wrote", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const first = yield* start(yield* temporary, store);
      expect(store.state.writes[0]?.schema?.length).toBeGreaterThan(50);
      const { sql } = first;
      yield* sql.unsafe(project);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql.unsafe(thread("t"));
          yield* sql.unsafe(message("a", 1, "first words"));
          yield* sql
            .withTransaction(
              sql.unsafe(message("no", 2, "taken back")).pipe(Effect.andThen(Effect.fail("undo"))),
            )
            .pipe(Effect.ignore);
        }),
      );
      yield* durableCommit(sql, sql.unsafe(message("b", 3, "second words")));
      yield* sql.unsafe(message("c", 4, "third words"));
      yield* sql`DELETE FROM messages WHERE id = 'a'`;
      yield* sql`UPDATE feed_revision SET rev = rev + 5`;
      const before = dump(first.file);
      yield* first.stop;
      expect(first.lost).toEqual([]);
      expect(store.state.owner).toBeUndefined();

      const second = yield* start(yield* temporary, store);
      expect(yield* dumpOf(second)).toEqual(before);
      const found = yield* second.sql`SELECT message_id FROM message_search
        WHERE message_search MATCH 'words' ORDER BY rowid`;
      expect(found).toEqual([{ message_id: "b" }, { message_id: "c" }]);
    }).pipe(Effect.scoped),
  );

  it.live("sends only the new part of a reply being written, and has it whole after a crash", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, threads, stop } = yield* start(yield* temporary, store);
      yield* sql.unsafe(project);
      yield* sql.unsafe(thread("t"));
      const id = "t" as ThreadId;
      yield* threads.openMessage(id, { id: "m", role: "assistant", parts: [said("one")] });
      const count = store.state.writes.length;
      yield* threads.appendToMessage(id, "m", {
        parts: [{ at: 1, part: said("two") }],
        metadata: { model: "opus" },
        toolTimes: {},
      });
      const sent = store.state.writes.slice(count).flatMap(({ rows }) => rows);
      expect(sent.map(({ table, key }) => [table, ...key])).toEqual(
        expect.arrayContaining([
          ["message_progress", "t", "m", 1, ""],
          ["message_progress", "t", "m", -1, "model"],
        ]),
      );
      expect(sent).toHaveLength(2);
      yield* stop;

      const second = yield* start(yield* temporary, store);
      expect(yield* second.threads.getMessage(id, "m")).toEqual({
        id: "m",
        role: "assistant",
        metadata: { model: "opus" },
        parts: [said("one"), said("two")],
      });
    }).pipe(Effect.scoped),
  );

  it.live("keeps a branch's copied messages, and none that a rewind took away", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, threads, stop } = yield* start(yield* temporary, store);
      yield* sql.unsafe(project);
      const insert = (id: string) =>
        threads.insertThread({
          id: id as ThreadId,
          projectId: "p",
          title: id,
          userNamed: false,
          model: { agent: "claude", model: "opus" },
          mode: "default",
          checkout: { kind: "main", path: "/work" },
          labels: [],
          pinned: false,
          parked: false,
          unread: false,
          createdAt: 1,
          lastActivityAt: 1,
          agentSessionId: "session",
        } as unknown as Thread);
      const source = (yield* insert("t")).id;
      const branch = (yield* insert("b")).id;
      const say = (id: string, role: "user" | "assistant", text: string) =>
        threads.upsertMessage(source, { id, role, parts: [said(text)] });
      yield* say("u1", "user", "first ask");
      // A reply still held in pieces is copied whole.
      yield* threads.openMessage(source, { id: "a1", role: "assistant", parts: [said("one")] });
      yield* threads.appendToMessage(source, "a1", {
        parts: [{ at: 1, part: said("two") }],
        metadata: {},
        toolTimes: {},
      });
      yield* say("u2", "user", "second ask");
      yield* say("a2", "assistant", "second reply");
      yield* threads.copyMessages(source, branch, "a1");
      yield* threads.rewindThread(source, {
        messageId: "u2",
        role: "user",
        turnId: undefined,
        cwd: "/work",
        resumeAt: "agent-a1",
      });
      yield* stop;

      const again = yield* start(yield* temporary, store);
      const partsOf = (id: ThreadId) =>
        Effect.map(again.threads.listMessages(id), (all) => all.map(({ parts }) => parts));
      const kept = [[said("first ask")], [said("one"), said("two")]];
      expect(yield* partsOf(branch)).toEqual(kept);
      expect(yield* partsOf(source)).toEqual(kept);
      expect((yield* again.threads.getThread(source)).rewoundTo).toBe("agent-a1");
      const held = [...store.rows.values()].flatMap(({ row }) => JSON.stringify(row));
      expect(held.filter((row) => row.includes("second"))).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("sends one write for a transaction, and none for what is worked out or rolled back", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql } = yield* start(yield* temporary, store);
      yield* sql.unsafe(project);
      yield* sql.unsafe(thread("t"));
      yield* sql.unsafe(message("a", 1, "x"));
      const count = store.state.writes.length;
      yield* sql`UPDATE messages SET search_pending = 1 - search_pending`;
      yield* sql`UPDATE messages SET seq = seq`;
      yield* sql`SELECT * FROM messages`;
      yield* sql
        .withTransaction(sql.unsafe(message("b", 2, "x")).pipe(Effect.andThen(Effect.fail("no"))))
        .pipe(Effect.ignore);
      yield* sql.unsafe(message("a", 9, "the same id")).pipe(Effect.ignore);
      expect(store.state.writes).toHaveLength(count);
      yield* sql.withTransaction(
        Effect.all([sql.unsafe(message("b", 2, "x")), sql.unsafe(message("c", 3, "x"))]),
      );
      expect(store.state.writes).toHaveLength(count + 1);
      expect(store.state.writes.at(-1)?.rows.map(({ table, key }) => [table, key])).toEqual([
        ["messages", ["t", "b"]],
        ["messages", ["t", "c"]],
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("keeps a write once though its answers are lost", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, lost } = yield* start(yield* temporary, store);
      const count = store.state.writes.length;
      store.state.loseAnswers = 2;
      yield* sql.unsafe(project);
      expect(store.state.writes).toHaveLength(count + 1);
      expect(yield* sql`SELECT id FROM projects`).toEqual([{ id: "p" }]);
      expect(lost).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "sends again what a store that went back has lost, with the next write or by itself",
    () =>
      Effect.gen(function* () {
        const store = memoryStore();
        const { sql, lost, file, stop } = yield* start(yield* temporary, store, {
          renewMs: 50,
          pieceSize: 300,
        });
        yield* sql.unsafe(project);
        yield* sql.unsafe(thread("t"));
        yield* sql.unsafe(message("m1", 1, "x".repeat(400)));
        const whole = store.state.commits;
        store.goBack(3);
        yield* sql.unsafe(message("m2", 2, "after"));
        expect(store.state.commits).toBeGreaterThan(whole);
        const all = new Map(store.rows);
        store.goBack(2);
        expect(store.rows).not.toEqual(all);
        yield* Effect.promise(() => vi.waitFor(() => expect(store.rows).toEqual(all)));
        expect(lost).toEqual([]);
        yield* stop;
        const again = yield* start(yield* temporary, store);
        expect(yield* dumpOf(again)).toEqual(dump(file));
      }).pipe(Effect.scoped),
  );

  it.live("remembers through an outage, however long, and looks once more as it stops", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, lost, stop } = yield* start(yield* temporary, store, { renewMs: 30 });
      yield* sql.unsafe(project);
      const all = new Map(store.rows);
      store.state.refuses = 503;
      yield* Effect.sleep(50);
      const now = Date.now();
      const later = vi.spyOn(Date, "now").mockImplementation(() => now + 200_000);
      store.goBack(1);
      store.state.refuses = undefined;
      yield* Effect.promise(() => vi.waitFor(() => expect(store.rows).toEqual(all)));
      later.mockRestore();
      expect(lost).toEqual([]);
      store.goBack(1);
      yield* stop;
      expect(store.rows).toEqual(all);
      expect(store.state.owner).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.live("sends every lost write again as it stops, though renewals find them missing too", () =>
    Effect.gen(function* () {
      for (let time = 0; time < 12; time += 1) {
        const store = memoryStore();
        const { sql, lost, stop } = yield* start(yield* temporary, store, {
          renewMs: 5,
          patienceMs: 5_000,
        });
        yield* sql.unsafe(project);
        for (const id of ["a", "b", "c", "d", "e"]) yield* sql.unsafe(thread(id));
        const all = new Map(store.rows);
        store.state.slowMs = 6;
        store.goBack(6);
        yield* stop;
        expect(store.rows).toEqual(all);
        expect(lost).toEqual([]);
        expect(store.state.owner).toBeUndefined();
      }
    }).pipe(Effect.scoped),
  );

  it.live("starts over when the store goes back again while it is sent what it lost", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, lost } = yield* start(yield* temporary, store, { renewMs: 20 });
      yield* sql.unsafe(project);
      for (const id of ["a", "b", "c", "d"]) yield* sql.unsafe(thread(id));
      const all = new Map(store.rows);
      store.state.backAt = store.state.commits;
      store.goBack(4);
      yield* Effect.promise(() => vi.waitFor(() => expect(store.rows).toEqual(all)));
      expect(store.state.backAt).toBeUndefined();
      expect(lost).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("stops when the store went back to before anything it remembers", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, lost } = yield* start(yield* temporary, store, { renewMs: 20 });
      yield* sql.unsafe(project);
      store.state.commits = -1;
      yield* Effect.promise(() => vi.waitFor(() => expect(lost).toHaveLength(1)));
      expect(lost[0]).toContain("went back further");
    }).pipe(Effect.scoped),
  );

  it.live("commits nothing the store doesn't have, and stops", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, lost, file } = yield* start(yield* temporary, store);
      store.state.refuses = 503;
      expect((yield* Effect.exit(sql.unsafe(project)))._tag).toBe("Failure");
      expect(lost).toHaveLength(1);
      store.state.refuses = undefined;
      expect((yield* Effect.exit(sql.unsafe(project)))._tag).toBe("Failure");
      expect(dump(file)["projects"]).toEqual([]);
      expect(store.rows.has(JSON.stringify(["projects", ["p"]]))).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("stops once another process holds the state", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const first = yield* start(yield* temporary, store);
      expect((yield* Effect.exit(start(yield* temporary, store)))._tag).toBe("Failure");
      store.state.owner = undefined;
      const second = yield* start(yield* temporary, store);
      expect((yield* Effect.exit(first.sql.unsafe(project)))._tag).toBe("Failure");
      expect(first.lost).toHaveLength(1);
      yield* second.sql.unsafe(project);
      expect(store.rows.has(JSON.stringify(["projects", ["p"]]))).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("stops when its writer dies, which may have been between the two commits", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const lost: Array<string> = [];
      const file = join(yield* temporary, "w.db");
      const context = yield* Layer.build(
        WriterWorker.layer({
          filename: file,
          keep: { save: () => Promise.resolve(), lost: (reason) => lost.push(reason) },
        }),
      );
      const sql = Context.get(context, SqlClient.SqlClient);
      if (!WriterWorker.isWriterClient(sql)) throw new Error("not a writer");
      const crash = sql[WriterWorker.crashWriter];
      yield* Effect.promise(() => crash());
      expect(lost).toHaveLength(1);
      expect(store.state.writes).toEqual([]);
      expect(existsSync(file)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("refuses a table whose changes it could not see", () =>
    Effect.gen(function* () {
      const file = join(yield* temporary, "w.db");
      const db = new DatabaseSync(file);
      db.exec("CREATE TABLE loose (a TEXT UNIQUE)");
      db.close();
      const exit = yield* Effect.exit(
        Layer.build(
          WriterWorker.layer({
            filename: file,
            keep: { save: () => Promise.resolve(), lost: () => undefined },
          }),
        ),
      );
      expect(inspect(exit, { depth: 9 })).toContain("loose has no primary key");
    }).pipe(Effect.scoped),
  );

  it.live("keeps what a migration changed, and nothing when it changed nothing", () =>
    Effect.gen(function* () {
      const dir = yield* temporary;
      const [before, after] = [join(dir, "before.db"), join(dir, "after.db")];
      const same = `CREATE TABLE same (id TEXT PRIMARY KEY, n); CREATE TABLE wider (id TEXT PRIMARY KEY);
        CREATE TABLE dropped (id TEXT PRIMARY KEY); INSERT INTO same VALUES ('a', 1), ('b', 2), ('c', 3);
        INSERT INTO wider VALUES ('w'); INSERT INTO dropped VALUES ('d');`;
      for (const [file, more] of [
        [before, ""],
        [
          after,
          `UPDATE same SET n = 5 WHERE id = 'a'; DELETE FROM same WHERE id = 'b';
           ALTER TABLE wider ADD COLUMN more TEXT DEFAULT 'x'; DROP TABLE dropped;`,
        ],
      ] as const) {
        const db = new DatabaseSync(file);
        db.exec(same + more);
        db.close();
      }
      expect(migratedWrite(before, before)).toBeUndefined();
      const write = migratedWrite(before, after);
      expect(write?.schema?.map(({ name }) => name)).toEqual(["same", "wider"]);
      expect(write?.rows).toEqual([
        { table: "same", key: ["a"], place: 1, row: { id: "a", n: 5 } },
        { table: "wider", key: ["w"], place: 1, row: { id: "w", more: "x" } },
        { table: "same", key: ["b"], place: 0, row: null },
        { table: "dropped", key: ["d"], place: 0, row: null },
      ]);
    }).pipe(Effect.scoped),
  );

  const settled = Effect.sleep("400 millis");

  it.live("keeps the small files as they change, and the next process starts with them", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const [one, two] = [yield* temporary, yield* temporary];
      const nonce = "a".repeat(32);
      const first = yield* start(one, store);
      const nonces = fileNonceStore(one);
      nonces.write({ nonces: [[nonce, 5]], floor: 1, seen: 1_790_000_000_000 });
      const budget = continuationBudgetAt(join(one, "continuations.json"));
      expect(budget.spendDurably(ThreadId.make("t"), 3, 10)).toBe("spent");
      const others = ["companion-threads.json", "kept-card-answers.json"];
      for (const name of others) writeFileSync(join(one, name), `{"from":"${name}"}`);
      yield* settled;
      const left = [...others, "remote-access/dial-nonces.json"].map((name) => `file ${name}`);
      expect(besideRows(store)).toEqual([...left, "file continuations.json"].toSorted());
      rmSync(join(one, "continuations.json"));
      yield* first.stop;
      expect(besideRows(store)).toEqual(left);

      continuationBudgetAt(join(two, "continuations.json")).spendDurably(ThreadId.make("x"), 1, 1);
      yield* start(two, store);
      expect(existsSync(join(two, "continuations.json"))).toBe(false);
      for (const name of others)
        expect(readFileSync(join(two, name), "utf8")).toBe(`{"from":"${name}"}`);
      const again = fileNonceStore(two);
      expect(again.read()).toEqual(nonces.read());
      expect(again.lastSeen?.()).toBe(nonces.lastSeen?.());
      const file = join(two, "remote-access", "dial-nonces.json");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readFileSync(file, "utf8")).toContain(nonce);
    }).pipe(Effect.scoped),
  );

  it.live("keeps what changes after something that came and went", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { kept } = yield* start(yield* temporary, store);
      kept.beside([metaRow("a", "1")]);
      kept.beside([metaRow("a", null)]);
      yield* settled;
      kept.beside([metaRow("b", "1")]);
      yield* settled;
      expect(besideRows(store)).toEqual(["event_sink.meta b"]);
    }).pipe(Effect.scoped),
  );

  const upsert = { type: "thread.upsert", at: 1, threadId: "t", data: {} } as const;

  it.live("keeps what the receiver has yet to confirm, and of a message only where it is", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const dir = yield* temporary;
      const first = yield* start(dir, store);
      const outbox = openOutbox(eventSinkFile(dir), { changed: first.kept.beside });
      outbox.setCreator("t", "person");
      const spoken = { ...sentEvent(2), data: { ...sentEvent(2).data, message: "what it said" } };
      outbox.append([upsert, sentEvent(1), spoken, upsert]);
      outbox.confirm(2);
      yield* settled;
      const written = store.state.writes.flatMap(({ rows }) => rows);
      const events = written.filter(({ table }) => table === "event_sink.events");
      expect(events).toHaveLength(2);
      expect(JSON.stringify(events)).not.toContain("what it said");
      expect(events.map(({ row }) => JSON.parse(String(row?.["body"])).at)).toEqual([
        spoken.at,
        upsert.at,
      ]);
      const { source, after } = outbox;
      const before = source();
      expect(after(0, 9)[0]).toMatchObject(spoken);
      outbox.close();
      yield* first.stop;

      const next = yield* temporary;
      const second = yield* start(next, store);
      const again = openOutbox(eventSinkFile(next), { changed: second.kept.beside });
      expect(again.cutOff).toBe(false);
      expect(again.source()).not.toBe(before);
      expect(again.after(0, 9)).toEqual([{ ...upsert, seq: 1 }]);
      expect(again.backfillNext()).toEqual({ threadId: "t", afterSeq: 1 });
      expect([...again.creators()]).toEqual([["t", "person"]]);
      again.confirm(1);
      yield* settled;
      expect(besideRows(store).filter((row) => row.startsWith("event_sink.events"))).toEqual([]);
      again.close();
    }).pipe(Effect.scoped),
  );

  it.live("sends again what threads said around the time their process died", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const [dir, next] = [yield* temporary, yield* temporary];
      const first = yield* start(dir, store);
      openOutbox(eventSinkFile(dir), { changed: first.kept.beside }).append([sentEvent(7)]);
      yield* settled;
      store.state.owner = undefined;
      const second = yield* start(next, store);
      const outbox = openOutbox(eventSinkFile(next), { changed: second.kept.beside });
      expect(outbox.cutOff).toBe(true);
      outbox.queueRecent([
        { id: "quiet", lastActivityAt: 1 },
        { id: "t", lastActivityAt: 200_000 },
        { id: "new", lastActivityAt: 200_000 },
      ]);
      expect(outbox.backfillNext()).toEqual({ threadId: "t", afterSeq: 6 });
      outbox.appendBackfill("t", [], "done");
      expect(outbox.backfillNext()).toEqual({ threadId: "new", afterSeq: 0 });
      outbox.close();
      expect(second.kept.epoch).toBeGreaterThan(first.kept.epoch);
    }).pipe(Effect.scoped),
  );

  it.live("starts again after a queue was put back alike, which moves its rows", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, stop } = yield* start(yield* temporary, store);
      const put = (owner: string, ...ids: ReadonlyArray<string>) =>
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM queue_items WHERE thread_id = ${owner}`;
            for (const [at, id] of ids.entries())
              yield* sql`INSERT INTO queue_items (thread_id, id, position, input)
                VALUES (${owner}, ${id}, ${at}, '{}')`;
          }),
        );
      yield* sql.unsafe(project);
      for (const id of ["x", "y"]) yield* sql.unsafe(thread(id));
      yield* put("y", "z");
      yield* put("x", "a");
      yield* put("y");
      yield* put("x", "a", "b");
      const items = "SELECT thread_id, id, position FROM queue_items ORDER BY thread_id, position";
      const before = yield* sql.unsafe(items);
      yield* stop;
      const again = yield* start(yield* temporary, store);
      expect(yield* again.sql.unsafe(items)).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.live("sends a large transaction in pieces that count as one", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const first = yield* start(yield* temporary, store, { pieceSize: 2_000 });
      const { sql } = first;
      yield* sql.unsafe(project);
      yield* sql.unsafe(thread("t"));
      const { commits, writes } = store.state;
      const count = writes.length;
      yield* sql.withTransaction(
        Effect.forEach(Array.from({ length: 20 }), (_, n) =>
          sql.unsafe(message(`m${n}`, n + 1, "many words ".repeat(40))),
        ),
      );
      expect(store.state.commits).toBeGreaterThan(commits + 4);
      expect(writes).toHaveLength(count + 1);
      expect(writes.at(-1)?.rows).toHaveLength(20);
      const before = dump(first.file);
      yield* first.stop;
      expect(yield* dumpOf(yield* start(yield* temporary, store))).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.live("waits out a store that can't tell who is asking, but not for ever", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      const { sql, lost } = yield* start(yield* temporary, store, { renewMs: 20, patienceMs: 900 });
      store.state.refuses = 401;
      const write = yield* Effect.forkScoped(sql.unsafe(project));
      yield* Effect.sleep(150);
      expect(lost).toEqual([]);
      store.state.refuses = undefined;
      yield* Fiber.join(write);
      expect(lost).toEqual([]);
      store.state.refuses = 401;
      yield* Effect.forkScoped(Effect.exit(sql.unsafe("UPDATE projects SET name = 'again'")));
      yield* Effect.promise(() => vi.waitFor(() => expect(lost).toHaveLength(1), 5_000));
    }).pipe(Effect.scoped),
  );

  it.live("wakes no store that sleeps for its hold or the rows beside, until a write waits", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      let asleep = false;
      const woke: Array<string> = [];
      const dropping: typeof fetch = (input, init) => {
        const path = new URL(String(input)).pathname;
        if (asleep && new Headers(init?.headers).get(CAN_WAIT_HEADER) === "1")
          return Promise.reject(new TypeError("connection reset"));
        if (asleep) woke.push(path);
        asleep = false;
        return store.fetch(input, init);
      };
      const { kept, sql, lost } = yield* start(yield* temporary, store, {
        renewMs: 20,
        patienceMs: 200,
        fetch: dropping,
      });
      yield* sql.unsafe(project);
      asleep = true;
      kept.beside([{ table: "event_sink.meta", key: ["last"], place: 0, row: { value: "1" } }]);
      yield* Effect.sleep(600);
      expect([lost, woke]).toEqual([[], []]);
      yield* sql.unsafe("UPDATE projects SET name = 'again'");
      expect(woke).toEqual(["/write"]);
      expect([...store.rows.keys()].some((at) => at.includes("event_sink.meta"))).toBe(true);
      expect(lost).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("keeps writes however they are spelled, counters, and a key whose letters changed", () =>
    Effect.gen(function* () {
      const file = join(yield* temporary, "w.db");
      const db = new DatabaseSync(file);
      db.exec(`CREATE TABLE n (id INTEGER PRIMARY KEY AUTOINCREMENT, a);
        CREATE TABLE repo (name TEXT COLLATE NOCASE PRIMARY KEY, a);
        INSERT INTO repo VALUES ('Foo', 1);`);
      db.close();
      const kept: Array<ReadonlyArray<KeptRow>> = [];
      const context = yield* Layer.build(
        WriterWorker.layer({
          filename: file,
          keep: { save: (rows) => Promise.resolve(void kept.push(rows)), lost: () => undefined },
        }),
      );
      const sql = Context.get(context, SqlClient.SqlClient);
      yield* sql.unsafe("-- why\nINSERT INTO repo VALUES ('bar', 1)");
      yield* sql.withTransaction(
        sql`INSERT INTO n (a) VALUES (1)`.pipe(Effect.andThen(sql`DELETE FROM n`)),
      );
      yield* sql.withTransaction(
        sql`DELETE FROM repo WHERE name = 'foo'`.pipe(
          Effect.andThen(sql`INSERT INTO repo VALUES ('foo', 1)`),
        ),
      );
      expect(kept.map((rows) => rows.map(({ table, key, row }) => [table, key, row]))).toEqual([
        [["repo", ["bar"], { name: "bar", a: 1 }]],
        [["sqlite_sequence", ["n"], { name: "n", seq: 1 }]],
        [
          ["repo", ["foo"], { name: "foo", a: 1 }],
          ["repo", ["Foo"], null],
        ],
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("stops when its writer dies with a write kept but not committed here", () =>
    Effect.gen(function* () {
      const file = join(yield* temporary, "w.db");
      const db = new DatabaseSync(file);
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY)");
      db.close();
      const lost: Array<string> = [];
      const saving = Promise.withResolvers<void>();
      const saved = Promise.withResolvers<void>();
      const context = yield* Layer.build(
        WriterWorker.layer({
          filename: file,
          keep: {
            save: () => {
              saving.resolve();
              return saved.promise;
            },
            lost: (reason) => lost.push(reason),
          },
        }),
      );
      const sql = Context.get(context, SqlClient.SqlClient);
      if (!WriterWorker.isWriterClient(sql)) throw new Error("not a writer");
      const crash = sql[WriterWorker.crashWriter];
      const write = yield* Effect.forkScoped(Effect.exit(sql`INSERT INTO t VALUES (1)`));
      yield* Effect.promise(() => saving.promise);
      yield* Effect.promise(() => crash());
      saved.resolve();
      expect((yield* Fiber.join(write))._tag).toBe("Failure");
      expect(lost.length).toBeGreaterThan(0);
      expect(dump(file)["t"]).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
