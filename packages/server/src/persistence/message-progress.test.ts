import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { describe, expect, it } from "@effect/vitest";
import type { GramUIMessage, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlClient } from "../platform/unstable.ts";
import { migrations, migratorOptions } from "./migrations.ts";
import { ServerRecords } from "./server-records.ts";
import { ThreadStore } from "./thread-store.ts";

const T1 = "t1" as ThreadId;

const message = (id: string, ...texts: ReadonlyArray<string>): GramUIMessage => ({
  id,
  role: "assistant",
  metadata: { model: "opus" },
  parts: texts.map((text) => ({ type: "text", text })),
});

const thread = {
  id: T1,
  projectId: "p1",
  title: "rewrite",
  model: { agent: "claude", model: "opus" },
  mode: "default",
  checkout: { kind: "main", path: "/work/repo" },
  labels: [],
  userNamed: false,
  pinned: false,
  parked: false,
  unread: false,
  createdAt: 1,
  lastActivityAt: 1,
} as unknown as Thread;

const file = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-progress-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
).pipe(Effect.map((dir) => join(dir, "gram.db")));

/** How the Gram before `0038_message_progress` stored a message. */
const olderSave = (sql: SqlClient.SqlClient, stored: GramUIMessage, pending: 1 | null) =>
  Effect.gen(function* () {
    yield* sql`UPDATE feed_revision SET rev = rev + 1`;
    yield* sql`UPDATE threads SET feed_rev = (SELECT rev FROM feed_revision) WHERE id = ${T1}`;
    yield* sql`INSERT INTO messages (thread_id, id, seq, role, turn_id, message, rev, search_pending)
      SELECT ${T1}, ${stored.id}, (SELECT COALESCE(MAX(seq), 0) + 1 FROM messages), 'assistant', NULL,
        ${JSON.stringify(stored)}, rev, ${pending} FROM feed_revision WHERE true
      ON CONFLICT (thread_id, id) DO UPDATE SET role = excluded.role, message = excluded.message,
        rev = excluded.rev, search_pending = excluded.search_pending`;
  });

const found = (query: string) =>
  Effect.gen(function* () {
    const { search } = yield* ServerRecords;
    return (yield* search.threads({ query })).hits.map((hit) => hit.messageId);
  });

describe("a database that an older Gram wrote", () => {
  it.live("opens with every message as it was, the one a crash cut off among them", () =>
    Effect.gen(function* () {
      const path = yield* file;
      const before = Object.entries(migrations).filter(([key]) => key < "0038");
      const messages = [
        message("whole", "all of it"),
        message("cut", "saved before the crash", "flamegraph"),
      ];
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO projects (id, root, name) VALUES ('p1', '/work/repo', 'repo')`;
        yield* sql`INSERT INTO threads (id, project_id, created_at, last_activity_at, thread_json)
          VALUES (${T1}, 'p1', 1, 1, ${JSON.stringify(thread)})`;
        yield* olderSave(sql, messages[0]!, null);
        yield* olderSave(sql, messages[1]!, 1);
      }).pipe(
        Effect.provide(
          SqliteMigrator.layer(migratorOptions(Object.fromEntries(before))).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: path })),
          ),
        ),
      );
      for (let start = 0; start < 2; start++)
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          expect(yield* store.listMessages(T1)).toEqual(messages);
          expect((yield* store.feedRevision(T1))?.rev).toBe(2);
          // It isn't open here, so a writer that goes on with it stores it whole.
          expect(
            yield* store.appendToMessage(T1, "cut", { parts: [], metadata: {}, toolTimes: {} }),
          ).toBe(false);
          yield* found("flamegraph").pipe(
            Effect.repeat({ until: (hits) => hits.length > 0, times: 200 }),
          );
          expect(yield* found("flamegraph")).toEqual(["cut"]);
        }).pipe(Effect.provide(ThreadStore.layerSqlite(path)));
    }),
  );
});

it.live(
  "a start settles a reply cut off open, in a revision a client that saw it open is sent",
  () =>
    Effect.gen(function* () {
      const path = yield* file;
      const opened = yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
        yield* store.insertThread({ ...thread, projectId: project.id });
        const rev = yield* store.openMessage(T1, message("reply", "one"));
        const parts = [{ at: 1, part: { type: "text", text: "two" } }];
        yield* store.appendToMessage(T1, "reply", { parts, metadata: {}, toolTimes: {} });
        return rev;
      }).pipe(Effect.provide(ThreadStore.layerSqlite(path)));
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        const since = yield* store
          .messagesSince(T1, opened, 10)
          .pipe(
            Effect.repeat({ until: (sent) => sent !== undefined && sent.length > 0, times: 200 }),
          );
        expect(since).toEqual([message("reply", "one", "two")]);
        expect((yield* store.feedRevision(T1))?.rev).toBeGreaterThan(opened);
      }).pipe(Effect.provide(ThreadStore.layerSqlite(path)));
    }),
);
