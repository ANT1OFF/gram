import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as TestClock from "effect/testing/TestClock";
import { afterStart, ServerAnswers } from "../platform/after-start.ts";
import { SqlClient } from "../platform/unstable.ts";
import {
  cleanUp,
  type CleanUpBounds,
  CLEANUP_READS,
  queuedMessagesCleanup,
} from "./boot-cleanup.ts";
import { DAY_MS } from "../zone-time.ts";
import { historyPrunes } from "./history-prune.ts";
import { ThreadStore } from "./thread-store.ts";

const withDatabase = <A, E, B, F>(
  before: Effect.Effect<A, E, ThreadStore | SqlClient.SqlClient>,
  after: Effect.Effect<B, F, ThreadStore | SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-boot-cleanup-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    const file = join(dir, "gram-v1.db");
    yield* before.pipe(Effect.provide(ThreadStore.layerSqlite(file)));
    yield* after.pipe(Effect.provide(ThreadStore.layerSqlite(file)));
  }).pipe(Effect.scoped);

const insertThread = (id: string) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const project = yield* store.ensureProject({ root: "/repo", name: "repo" });
    yield* store.insertThread({
      id: id as ThreadId,
      projectId: project.id,
      title: id,
      model: { agent: "claude", model: "sonnet" },
      userNamed: false,
      mode: "default",
      checkout: { kind: "main", path: "/repo" },
      labels: [],
      pinned: false,
      parked: false,
      unread: false,
      createdAt: 1,
      lastActivityAt: 1,
    });
  });

const rowsOf = (table: string, column: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ value: string }>`SELECT ${sql(column)} AS value
      FROM ${sql(table)} ORDER BY 1`;
    return rows.map((row) => row.value);
  });

const bounds = (some: Partial<CleanUpBounds> = {}): CleanUpBounds => ({
  now: Date.now(),
  startedAt: Date.now(),
  takenOut: new Set(),
  ...some,
});

describe("the cleanup of a start", () => {
  it.live("drops what a gone thread left and keeps what an open or a closed one has", () =>
    withDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertThread("open");
        yield* sql`INSERT INTO closed_threads (thread_id, closed_at, data)
          VALUES ('closed', ${Date.now()}, '{}')`;
        for (const id of ["open", "closed", "gone"]) {
          yield* sql`INSERT INTO closed_messages (thread_id, id, seq, role, message)
            VALUES (${id}, 'm', 1, 'user', '{}')`;
          yield* sql`INSERT INTO closed_turns (id, thread_id, started_at) VALUES (${id}, ${id}, 1)`;
          yield* sql`INSERT INTO worker_reports (thread_id, workspace_id, at, data)
            VALUES (${id}, 'w', 1, '{}')`;
          yield* sql`INSERT INTO side_answers
            (id, thread_id, started_at, ended_at, reason, agent, model_conflict)
            VALUES (${id}, ${id}, 1, 2, 'completed', 'claude', 0)`;
          yield* sql`INSERT INTO thread_plans (thread_id) VALUES (${id})`;
          yield* sql`INSERT INTO message_receipts (thread_id, client_message_id, fingerprint)
            VALUES (${id}, 'c', 'f')`;
        }
      }),
      Effect.gen(function* () {
        for (const table of ["closed_messages", "closed_turns"])
          expect(yield* rowsOf(table, "thread_id"), table).toEqual(["closed"]);
        for (const table of ["worker_reports", "thread_plans", "message_receipts", "side_answers"])
          expect(yield* rowsOf(table, "thread_id"), table).toEqual(["closed", "open"]);
      }),
    ),
  );

  it.live("deletes only the messages that share both their thread and id with a queued item", () =>
    withDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        for (const id of ["a", "b"]) {
          yield* insertThread(id);
          for (const [seq, message] of ["queued", "sent"].entries())
            yield* sql`INSERT INTO messages (thread_id, id, seq, role, message)
              VALUES (${id}, ${message}, ${seq}, 'user', '{}')`;
        }
        yield* sql`INSERT INTO queue_items (thread_id, id, position, input)
          VALUES ('a', 'queued', 0, '{}')`;
      }),
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const sql = yield* SqlClient.SqlClient;
        expect(yield* store.deleteQueuedMessages()).toBe(1);
        const left = yield* sql<{ thread_id: string; id: string }>`SELECT thread_id, id
          FROM messages ORDER BY thread_id, id`;
        expect(left.map((row) => `${row.thread_id}/${row.id}`)).toEqual([
          "a/sent",
          "b/queued",
          "b/sent",
        ]);
        expect(yield* store.deleteQueuedMessages()).toBe(0);
      }),
    ),
  );

  it.live("goes through every thread, however many a table holds rows of", () =>
    withDatabase(
      Effect.void,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertThread("t0450");
        yield* sql`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 900)
          INSERT INTO message_receipts (thread_id, client_message_id, fingerprint)
          SELECT printf('t%04d', i / 2), 'c' || i, 'f' FROM n`;
        yield* cleanUp(sql, bounds());
        expect(yield* rowsOf("message_receipts", "thread_id")).toEqual(["t0450"]);
      }),
    ),
  );

  it.live("keeps the history of a thread that is being reopened meanwhile", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-boot-cleanup-"))),
        (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
      );
      const answering = yield* Latch.make(false);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* ThreadStore;
        const id = "reopened" as ThreadId;
        yield* insertThread(id);
        yield* sql`INSERT INTO messages (thread_id, id, seq, role, message)
          VALUES (${id}, 'm', 1, 'user', '{}')`;
        for (const threadId of [id, "gone"]) {
          yield* sql`INSERT INTO message_receipts (thread_id, client_message_id, fingerprint)
            VALUES (${threadId}, 'c', 'f')`;
          yield* sql`INSERT INTO worker_reports (thread_id, workspace_id, at, data)
            VALUES (${threadId}, 'w', 1, '{}')`;
          yield* sql`INSERT INTO orchestration_events (workspace_id, at, kind, data)
            VALUES (${threadId}, 1, 'spawn', ${JSON.stringify({ threadId })})`;
        }
        yield* store.closeThread(id, Date.now());
        expect(yield* store.takeClosed(id)).toBeDefined();

        yield* answering.open;
        yield* TestClock.adjust("1 minute");
        while ((yield* rowsOf("orchestration_events", "workspace_id")).includes("gone"))
          yield* Effect.promise(() => new Promise((next) => setImmediate(next)));
        for (const table of ["closed_messages", "message_receipts", "worker_reports"])
          expect(yield* rowsOf(table, "thread_id"), table).toEqual([id]);
        expect(yield* rowsOf("orchestration_events", "workspace_id")).toEqual([id]);

        yield* insertThread(id);
        yield* store.restoreClosedHistory(id);
        expect(yield* rowsOf("messages", "thread_id")).toEqual([id]);
      }).pipe(
        Effect.provide(ThreadStore.layerSqlite(join(dir, "gram-v1.db"))),
        Effect.provideService(ServerAnswers, answering.await),
      );
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.live("keeps what a worker reported since the start", () =>
    withDatabase(
      Effect.void,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        for (const at of [10, 30])
          yield* sql`INSERT INTO worker_reports (thread_id, workspace_id, at, data)
            VALUES ('gone', 'w', ${at}, '{}')`;
        yield* cleanUp(sql, bounds({ startedAt: 20 }));
        expect(yield* rowsOf("worker_reports", "at")).toEqual([30]);
      }),
    ),
  );

  it.live("drops waits resolved over a month ago, and no other", () =>
    withDatabase(
      Effect.void,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* insertThread("open");
        const now = Date.now();
        for (const [id, resolvedAt] of [
          ["old", now - 31 * DAY_MS],
          ["recent", now - 29 * DAY_MS],
          ["waiting", null],
        ] as const)
          yield* sql`INSERT INTO wait_items (id, thread_id, item, created_at, resolved_at)
            VALUES (${id}, 'open', '{}', 1, ${resolvedAt})`;
        yield* cleanUp(sql, bounds({ now }));
        expect(yield* rowsOf("wait_items", "id")).toEqual(["recent", "waiting"]);
      }),
    ),
  );

  it.live("waits a minute after the server answers, where a start is held up", () =>
    Effect.gen(function* () {
      const answering = yield* Latch.make(false);
      const ran: Array<string> = [];
      yield* afterStart(
        Effect.sync(() => void ran.push("clean-up")),
        "1 minute",
      ).pipe(Effect.provideService(ServerAnswers, answering.await));
      yield* TestClock.adjust("1 hour");
      expect(ran).toEqual([]);
      yield* answering.open;
      yield* TestClock.adjust("59 seconds");
      expect(ran).toEqual([]);
      yield* TestClock.adjust("1 second");
      expect(ran).toEqual(["clean-up"]);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.live("reads no table that holds the history from end to end", () =>
    withDatabase(
      Effect.void,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const scansOf = (query: string) =>
          Effect.gen(function* () {
            const plan = yield* sql.unsafe<{ detail: string; parent: number }>(
              `EXPLAIN QUERY PLAN ${query}`,
              Array.from({ length: query.split("?").length - 1 }, () => 0),
            );
            expect(plan.length).toBeGreaterThan(0);
            return plan.filter(
              ({ detail }) => detail.startsWith("SCAN ") && !detail.includes("COVERING INDEX"),
            );
          });
        const [queued] = queuedMessagesCleanup(sql).compile();
        const scanned = yield* Effect.forEach([...CLEANUP_READS, queued], scansOf);
        const batchOfThreads = "SCAN found";
        expect(scanned.flat().filter(({ detail }) => detail !== batchOfThreads)).toEqual([]);

        const prunes = historyPrunes(sql, Date.now()).map((prune) => prune.compile()[0]);
        const inPrunes = (yield* Effect.forEach(prunes, scansOf)).flat();
        expect(inPrunes.filter(({ parent }) => parent === 0)).toEqual([]);
        expect(inPrunes.map(({ detail }) => detail)).toEqual([
          "SCAN orchestration_events",
          "SCAN json_each VIRTUAL TABLE INDEX 1:",
          "SCAN settings_audit",
          "SCAN settings_audit",
          "SCAN actor_events",
          "SCAN actor_events",
        ]);
      }),
    ),
  );
});
