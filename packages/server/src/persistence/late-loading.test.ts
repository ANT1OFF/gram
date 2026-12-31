import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import { inspect } from "node:util";
import { SqlClient } from "../platform/unstable.ts";
import { KeptStoreClient } from "./kept-client.ts";
import { loadThreads, namingThreads, threadsStillLate } from "./late-loading.ts";
import { TEXTS_START } from "./message-texts.ts";
import { searchThreads, searchWorkspaceTranscripts } from "./search.ts";
import {
  dump,
  idsOf,
  memoryStore,
  message,
  ofThread,
  project,
  said,
  start,
  temporary,
  thread,
  twoThreads,
} from "./kept-store.testing.ts";
import type { MemoryStore } from "./kept-store.testing.ts";

type Step =
  | {
      readonly does: "all or nothing";
      readonly fails: boolean;
      readonly steps: ReadonlyArray<Step>;
    }
  | { readonly does: string; readonly of: string; readonly id: string };
const OF = ["t1", "t2", "t3"];
const DOES = [
  "change",
  "delete",
  "add",
  "count",
  "list",
  "close",
  "reopen",
  "remove",
  "all",
  "pin",
];

/** Steps on some threads, transactions in one another among them, about half of those undone. */
const stepsOf = (seed: number): ReadonlyArray<Step> => {
  let state = seed * 7919;
  const below = (n: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % n;
  };
  const step = (depth: number): Step =>
    depth < 3 && below(3) === 0
      ? {
          does: "all or nothing",
          fails: below(2) === 0,
          steps: Array.from({ length: 1 + below(4) }, () => step(depth + 1)),
        }
      : {
          does: DOES[below(DOES.length)] ?? "count",
          of: OF[below(OF.length)] ?? "t1",
          id: `m${below(4)}`,
        };
  return Array.from({ length: 12 }, () => step(0));
};

const take = (
  sql: SqlClient.SqlClient,
  step: Step,
  found: Array<unknown>,
): Effect.Effect<void, unknown> => {
  if ("steps" in step)
    return sql
      .withTransaction(
        Effect.gen(function* () {
          for (const each of step.steps) yield* take(sql, each, found);
          if (step.fails) return yield* Effect.fail("undone");
        }),
      )
      .pipe(Effect.catch((error) => (error === "undone" ? Effect.void : Effect.fail(error))));
  const { of, id } = step;
  const statements = {
    change: [sql`UPDATE messages SET rev = rev + 100 WHERE thread_id = ${of} AND id = ${id}`],
    delete: [sql`DELETE FROM messages WHERE thread_id = ${of} AND id = ${id} RETURNING id`],
    add: [
      sql`INSERT INTO messages (thread_id, id, seq, role, message, rev)
        SELECT ${of}, ${id}, (SELECT coalesce(max(seq), 0) + 1 FROM messages
          WHERE thread_id = ${of}), 'user', '{"id":"x","role":"user","parts":[]}', 1
        WHERE EXISTS (SELECT 1 FROM threads WHERE id = ${of}) ON CONFLICT DO NOTHING`,
    ],
    count: [sql`SELECT count(*) AS n FROM messages WHERE thread_id = ${of}`],
    list: [sql`SELECT id, seq, rev FROM messages WHERE thread_id = ${of} ORDER BY seq, id`],
    close: [
      sql`DELETE FROM closed_messages WHERE thread_id = ${of}`,
      sql`INSERT INTO closed_messages (thread_id, id, seq, role, message)
        SELECT thread_id, id, seq, role, message FROM messages WHERE thread_id = ${of}`,
      sql`DELETE FROM messages WHERE thread_id = ${of}`,
    ],
    reopen: [
      sql`INSERT INTO messages (thread_id, id, seq, role, message, rev)
        SELECT thread_id, id, seq + 100, role, message, 5 FROM closed_messages
        WHERE thread_id = ${of} AND EXISTS (SELECT 1 FROM threads WHERE id = ${of})
        ON CONFLICT DO NOTHING`,
      sql`DELETE FROM closed_messages WHERE thread_id = ${of}`,
    ],
    remove: [sql`DELETE FROM threads WHERE id = ${of}`],
    pin: [sql`UPDATE threads SET pinned = 1 - pinned WHERE id = ${of}`],
  }[step.does];
  return statements === undefined
    ? Effect.map(sql`SELECT thread_id, id, rev FROM messages ORDER BY thread_id, id`, (rows) => {
        found.push(rows);
      })
    : Effect.forEach(statements, (each) =>
        Effect.map(namingThreads(each), (rows) => {
          found.push(rows);
        }),
      ).pipe(Effect.asVoid);
};

/** `store`, whose loads of the thread `of` alone are answered by `answer`. */
const answering = (
  store: MemoryStore,
  of: string,
  answer: () => Promise<Response | undefined>,
) => ({
  ...store,
  fetch: (async (input, init) =>
    (String(init?.body).includes(`"threads":["${of}"]`) ? await answer() : undefined) ??
    store.fetch(input, init)) satisfies typeof fetch,
});

describe("messages loaded late", () => {
  const [t, u] = ["t" as ThreadId, "u" as ThreadId];
  it.live("loads a thread's messages when they are first asked for, and only its own", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const { sql, threads, stop } = yield* start(yield* temporary, store);
      expect(store.state.asked).toEqual([]);
      const writes = store.state.writes.length;
      expect(yield* threads.messageCount(t)).toBe(2);
      expect(idsOf(yield* threads.listMessages(t))).toEqual(["a", "b"]);
      expect(yield* threads.hasMessages("nobody" as ThreadId)).toBe(false);
      expect(store.state.asked).toEqual(["t"]);
      expect(store.state.writes).toHaveLength(writes);
      yield* threads.upsertMessage(u, { id: "d", role: "user", parts: [said("more")] });
      expect(idsOf(yield* threads.listMessages(u))).toEqual(["c", "d"]);
      expect(store.state.asked).toEqual(["t", "u"]);
      expect(
        yield* sql`SELECT message_id FROM message_search WHERE message_search MATCH 'words'
          ORDER BY message_id`,
      ).toEqual([{ message_id: "a" }, { message_id: "b" }, { message_id: "c" }]);
      yield* stop;
      expect([...store.rows.keys()].filter((key) => key.startsWith('["messages"'))).toHaveLength(4);
    }).pipe(Effect.scoped),
  );

  it.live("loads every thread's for a statement that doesn't say whose it reads", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const { sql } = yield* start(yield* temporary, store);
      expect(yield* sql`SELECT count(*) AS n FROM messages`).toEqual([{ n: 3 }]);
      expect(store.state.asked).toEqual(["t", "u"]);
    }).pipe(Effect.scoped),
  );

  it.live("loads in a transaction what it needs, again if that is undone, and keeps the rest", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const { sql, threads, lost } = yield* start(yield* temporary, store);
      const count = (id: string) =>
        namingThreads(sql`SELECT count(*) AS n FROM messages WHERE thread_id = ${id}`);
      const writes = store.state.writes.length;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE threads SET pinned = 1 WHERE id = 't'`;
          yield* sql
            .withTransaction(Effect.andThen(count("u"), Effect.fail("undo")))
            .pipe(Effect.ignore);
          expect(yield* count("t")).toEqual([{ n: 2 }]);
          yield* sql`UPDATE messages SET rev = 7 WHERE thread_id = ${"t"} AND id = 'a'`.pipe(
            namingThreads,
          );
        }),
      );
      const [write, ...more] = store.state.writes.slice(writes);
      expect(more).toEqual([]);
      expect(write?.rows.map(({ table, key }) => [table, ...key])).toEqual([
        ["threads", "t"],
        ["messages", "t", "a"],
      ]);
      yield* sql
        .withTransaction(Effect.andThen(count("u"), Effect.fail("undo")))
        .pipe(Effect.ignore);
      expect(idsOf(yield* threads.listMessages(u))).toEqual(["c"]);
      expect(store.state.asked).toEqual(["u", "t", "u", "u"]);
      expect(lost).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live("sends nothing as deleted that an undone savepoint had loaded", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const { sql, threads, stop } = yield* start(yield* temporary, store);
      const writes = store.state.writes.length;
      const change = (id: string) =>
        namingThreads(sql`UPDATE messages SET rev = 7 WHERE thread_id = ${id}`);
      const undone = (id: string) =>
        Effect.ignore(sql.withTransaction(Effect.andThen(change(id), Effect.fail("undo"))));
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE threads SET pinned = 1 WHERE id = 't'`;
          yield* sql
            .withTransaction(
              Effect.andThen(Effect.andThen(change("t"), change("u")), Effect.fail("undo")),
            )
            .pipe(Effect.ignore);
        }),
      );
      yield* sql.withTransaction(undone("t"));
      expect(
        store.state.writes
          .slice(writes)
          .flatMap(({ rows }) => rows.map(({ table, key }) => [table, ...key])),
      ).toEqual([["threads", "t"]]);
      expect(idsOf(yield* threads.listMessages(t))).toEqual(["a", "b"]);
      yield* threads.deleteMessage(t, "a");
      yield* stop;
      expect([...store.rows.keys()].filter((key) => key.startsWith('["messages"'))).toEqual([
        '["messages",["t","b"]]',
        '["messages",["u","c"]]',
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("shows a read beside the writer what a transaction under way has loaded", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const { sql, threads } = yield* start(yield* temporary, store);
      yield* sql`UPDATE threads SET thread_json = json_set(thread_json, '$.workspaceId', 'w')`;
      const loaded = Latch.makeUnsafe(false);
      const go = Latch.makeUnsafe(false);
      const writer = yield* Effect.forkScoped(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* namingThreads(sql`SELECT count(*) FROM messages WHERE thread_id = ${"t"}`);
              yield* loaded.open;
              yield* go.await;
              return yield* Effect.fail("undo");
            }),
          )
          .pipe(Effect.ignore),
      );
      yield* loaded.await;
      const readers = yield* Effect.forkScoped(
        Effect.all(
          [
            threads.messageTextsAfter(t, TEXTS_START, 10),
            searchWorkspaceTranscripts({ workspaceId: "w", query: "words" }).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
            ),
          ],
          { concurrency: "unbounded" },
        ),
      );
      yield* Effect.sleep(100);
      expect(readers.pollUnsafe()).toBeUndefined();
      yield* go.open;
      yield* Fiber.join(writer);
      const [found, { hits }] = yield* Fiber.join(readers);
      expect(found).toHaveLength(2);
      expect(hits).toHaveLength(3);
    }).pipe(Effect.scoped),
  );

  it.live("asks again when a store being replaced refuses what it had begun to answer", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      store.state.olderAnswers = 1;
      const { threads } = yield* start(yield* temporary, store);
      expect(store.state.asked).toEqual([]);
      store.state.olderAnswers = 1;
      expect(yield* threads.messageCount(t)).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("has a message whose thread is gone from the start, as a full load has", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const [first] = [...store.rows.values()].filter(({ table }) => table === "messages");
      if (first?.row == null) return yield* Effect.die("no message");
      store.rows.set("orphan", {
        ...first,
        key: ["x", "o"],
        place: 99,
        row: { ...first.row, thread_id: "x", id: "o" },
      });
      const { sql } = yield* start(yield* temporary, store);
      expect(store.state.asked).toEqual(["x"]);
      expect(yield* sql`SELECT count(*) AS n FROM messages`).toEqual([{ n: 4 }]);
    }).pipe(Effect.scoped),
  );

  it.live("loads a page at a time, goes on where a load broke off, and shares what it loads", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      store.state.pageRows = 1;
      const { sql, threads } = yield* start(yield* temporary, store);
      store.state.breaksAt = 1;
      expect((yield* Effect.exit(threads.messageCount(t)))._tag).toBe("Failure");
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE threads SET pinned = 1 WHERE id = 'u'`;
          const count = namingThreads(sql`SELECT count(*) FROM messages WHERE thread_id = ${"t"}`);
          expect((yield* Effect.exit(count))._tag).toBe("Failure");
        }),
      );
      store.state.breaksAt = undefined;
      store.state.asked.length = 0;
      const search = searchThreads({ query: "words" }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      const all = yield* Effect.all(
        Array.from({ length: 5 }, () => search),
        { concurrency: "unbounded" },
      );
      expect(all.map(({ hits }) => hits.length)).toEqual([3, 3, 3, 3, 3]);
      expect(store.state.asked).toEqual(["t", "u"]);
    }).pipe(Effect.scoped),
  );

  it.live("deletes, closes and brings back threads nobody had opened", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const second = yield* start(yield* temporary, store);
      yield* second.sql`UPDATE threads SET thread_json = json_set(thread_json, '$.labels', json('[]'))`;
      yield* second.threads.closeThread(t, 5);
      yield* second.sql`DELETE FROM threads WHERE id = ${"u"}`.pipe(namingThreads);
      yield* second.stop;
      const kept = [...store.rows.values()].filter(({ table }) => table.endsWith("messages"));
      expect(kept.map(({ table, key }) => [table, ...key]).toSorted()).toEqual([
        ["closed_messages", "t", "a"],
        ["closed_messages", "t", "b"],
      ]);
      const third = yield* start(yield* temporary, store);
      expect(idsOf(yield* third.threads.listClosedMessages(t))).toEqual(["a", "b"]);
      yield* third.threads.eraseClosed(t);
      yield* third.stop;
      expect([...store.rows.values()].filter(({ table }) => table.endsWith("messages"))).toEqual(
        [],
      );
    }).pipe(Effect.scoped),
  );

  it.live("cleans up after a start without loading the threads it leaves alone", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const first = yield* start(yield* temporary, store);
      yield* first.sql`INSERT INTO queue_items (thread_id, id, position, input)
        VALUES ('t', 'a', 0, '{}'), ('t', 'z', 1, '{}')`;
      yield* first.sql`INSERT INTO closed_threads (thread_id, closed_at, data)
        VALUES ('closed', ${Date.now()}, '{}')`;
      for (const id of ["closed", "gone"])
        yield* first.sql`INSERT INTO closed_messages (thread_id, id, seq, role, message)
          VALUES (${id}, 'm', 1, 'user', '{}')`;
      yield* first.stop;

      store.state.asked.length = 0;
      const second = yield* start(yield* temporary, store);
      expect(yield* second.threads.deleteQueuedMessages()).toBe(1);
      expect(store.state.asked.toSorted()).toEqual(["gone", "t"]);
      yield* second.stop;
      const kept = [...store.rows.values()].filter(({ table }) => table.endsWith("messages"));
      expect(kept.map(({ table, key }) => [table, ...key]).toSorted()).toEqual([
        ["closed_messages", "closed", "m"],
        ["messages", "t", "b"],
        ["messages", "u", "c"],
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("finds words in threads nobody had opened, loading one workspace's where asked", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const first = yield* start(yield* temporary, store);
      yield* first.sql`UPDATE threads SET thread_json = json_set(thread_json, '$.workspaceId', id)`;
      yield* first.stop;
      const { sql } = yield* start(yield* temporary, store);
      store.state.asked.length = 0;
      const found = yield* searchWorkspaceTranscripts({ workspaceId: "u", query: "words" }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      expect(found.hits.map(({ messageId }) => messageId)).toEqual(["c"]);
      expect(store.state.asked).toEqual(["u"]);
    }).pipe(Effect.scoped),
  );

  it.live("has everything at the start from a store that can't leave messages out", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      store.state.isOlder = true;
      const { file, threads } = yield* start(yield* temporary, store);
      expect(dump(file)["messages"]).toHaveLength(3);
      expect(yield* threads.messageCount(t)).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("has everything at the start when a migration is to run", () =>
    Effect.gen(function* () {
      const client = new KeptStoreClient({
        url: "https://store.example.test/",
        token: () => Promise.resolve(undefined),
        onLost: () => undefined,
        fetch: yield* Effect.gen(function* () {
          const store = memoryStore();
          yield* twoThreads(store);
          return store.fetch;
        }),
      });
      const messagesFound = async (mayBeLate: boolean) => {
        let found = 0;
        for await (const { rows } of client.pages(() => mayBeLate))
          found += rows.filter(({ table }) => table === "messages").length;
        return [found, client.late.waiting.length];
      };
      expect(yield* Effect.promise(() => messagesFound(false))).toEqual([3, 0]);
      expect(yield* Effect.promise(() => messagesFound(true))).toEqual([0, 2]);
    }).pipe(Effect.scoped),
  );

  it.live("fails a read whose thread can't be loaded, and never shows it empty", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const { threads } = yield* start(yield* temporary, store);
      store.state.refuses = 503;
      const failed = yield* Effect.exit(threads.messageCount(t));
      expect(inspect(failed, { depth: 9 })).toContain("could not be loaded");
      store.state.refuses = undefined;
      expect(yield* threads.messageCount(t)).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("comes to the same as a full load whatever is done, undone and read meanwhile", () =>
    Effect.gen(function* () {
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const results = yield* Effect.forEach([true, false], (isOlder) =>
          Effect.gen(function* () {
            const store = memoryStore();
            const first = yield* start(yield* temporary, store);
            yield* first.sql.unsafe(project);
            for (const id of [...OF, "keep"]) {
              yield* first.sql.unsafe(thread(id));
              for (const n of [0, 1, 2])
                yield* first.sql.unsafe(message(`m${n}`, n + 1, "words").replace("'t'", `'${id}'`));
            }
            yield* first.stop;
            Object.assign(store.state, { isOlder, pageRows: 1 + (seed % 4), slowMs: 2 });
            const { sql, threads, lost, stop } = yield* start(yield* temporary, store);
            const seen = new Set<number>();
            const reader = yield* Effect.forkScoped(
              Effect.forever(
                Effect.gen(function* () {
                  const texts = yield* threads.messageTextsAfter(
                    ThreadId.make("keep"),
                    TEXTS_START,
                    10,
                  );
                  seen.add(texts.length);
                  yield* Effect.sleep(1);
                }),
              ),
            );
            const search = yield* Effect.forkScoped(
              searchThreads({ query: "words" }).pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
              ),
            );
            const found: Array<unknown> = [];
            for (const step of stepsOf(seed)) yield* take(sql, step, found);
            yield* Fiber.join(search);
            yield* Fiber.interrupt(reader);
            expect([...seen].filter((n) => n !== 3)).toEqual([]);
            expect(lost).toEqual([]);
            yield* stop;
            const kept = [...store.rows.values()]
              .filter((row) => ofThread(row) !== undefined || row.table === "threads")
              .map(({ table, key, row }) => JSON.stringify([table, key, row]))
              .toSorted();
            return { found, kept };
          }),
        );
        expect(results[1], `seed ${seed}`).toEqual(results[0]);
      }
    }).pipe(Effect.scoped),
  );

  it.live("finds what a search needs though a load it counted on was undone", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const first = yield* start(yield* temporary, store);
      yield* first.sql.unsafe(thread("v"));
      yield* first.sql.unsafe(message("d", 1, "slow words").replace("'t'", "'v'"));
      yield* first.sql`UPDATE threads SET thread_json = json_set(thread_json, '$.workspaceId', 'w')
        WHERE id <> 't'`;
      yield* first.stop;
      const { sql } = yield* start(yield* temporary, store);
      const loaded = Latch.makeUnsafe(false);
      const go = Latch.makeUnsafe(false);
      const undone = yield* Effect.forkScoped(
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* namingThreads(sql`SELECT count(*) FROM messages WHERE thread_id = ${"u"}`);
              yield* loaded.open;
              yield* go.await;
              return yield* Effect.fail("undone");
            }),
          )
          .pipe(Effect.ignore),
      );
      yield* loaded.await;
      const search = yield* Effect.forkScoped(
        loadThreads(sql, ["u"]).pipe(
          Effect.andThen(Effect.sync(() => threadsStillLate(sql).map(({ id }) => id))),
        ),
      );
      yield* Effect.sleep(50);
      yield* go.open;
      yield* Fiber.join(undone);
      expect(yield* Fiber.join(search)).toEqual(["t", "v"]);
    }).pipe(Effect.scoped),
  );

  it.live("opens a thread while another can't be loaded, alone or with others", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const stuck = answering(store, "t", () =>
        Promise.resolve(new Response("{}", { status: 503 })),
      );
      const both = answering(stuck, 't","u', () =>
        Promise.resolve(new Response("{}", { status: 503 })),
      );
      const { sql, threads } = yield* start(yield* temporary, both, { patienceMs: 60_000 });
      yield* Effect.forkScoped(Effect.exit(loadThreads(sql, ["t", "u"])));
      yield* Effect.sleep(50);
      yield* Effect.forkScoped(Effect.exit(threads.messageCount(t)));
      yield* Effect.sleep(50);
      expect(yield* threads.messageCount(u)).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.live("lets others write while a closed thread that is pushed out is loaded", () =>
    Effect.gen(function* () {
      const store = memoryStore();
      yield* twoThreads(store);
      const first = yield* start(yield* temporary, store);
      yield* first.sql`UPDATE threads SET thread_json = json_set(thread_json, '$.labels', json('[]'))`;
      for (let n = 0; n < 20; n += 1) {
        yield* first.sql`INSERT INTO closed_threads (thread_id, closed_at, data)
          VALUES (${`c${n}`}, ${n + 1}, '{}')`;
        yield* first.sql`INSERT INTO closed_messages (thread_id, id, seq, role, message)
          VALUES (${`c${n}`}, 'm', 1, 'user', '{}')`;
      }
      yield* first.stop;
      const answered = Promise.withResolvers<undefined>();
      const slow = answering(store, "c0", () => answered.promise);
      const { sql, threads } = yield* start(yield* temporary, slow);
      const closing = yield* Effect.forkScoped(threads.closeThread(t, 500));
      yield* Effect.sleep(100);
      yield* sql`UPDATE threads SET pinned = 1 WHERE id = 'u'`;
      answered.resolve(undefined);
      yield* Fiber.join(closing);
      const kept = new Set([...store.rows.values()].map(ofThread));
      expect([kept.has("c0"), kept.has("c1"), kept.has("t")]).toEqual([false, true, true]);
    }).pipe(Effect.scoped),
  );
});
