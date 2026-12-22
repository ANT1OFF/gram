import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";
import { orphanCleanups, queuedMessagesCleanup } from "./boot-cleanup.ts";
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

  it.live("reads no table that holds the history from end to end", () =>
    withDatabase(
      Effect.void,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const scans: Array<string> = [];
        for (const cleanup of [...orphanCleanups(sql), queuedMessagesCleanup(sql)]) {
          const [query] = cleanup.compile();
          const plan = yield* sql.unsafe<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`);
          expect(plan.length).toBeGreaterThan(0);
          scans.push(
            ...plan
              .map((step) => step.detail)
              .filter((step) => step.startsWith("SCAN ") && !step.includes("COVERING INDEX")),
          );
        }
        expect(scans).toEqual(["SCAN thread_plans"]);
      }),
    ),
  );
});
