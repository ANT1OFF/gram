import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  embeddingOn,
  type HostId,
  Settings,
  Thread,
  type ThreadId,
  WorkspaceId,
} from "@gram/contracts";
import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlClient } from "../platform/unstable.ts";
import { MIGRATIONS_TABLE, migrationLoader, migrations, migratorOptions } from "./migrations.ts";
import { LOCAL_PERSON, personKey } from "../embedding/person.ts";
import { ThreadStore } from "./thread-store.ts";
import { sharedLog } from "./shared-log-rows.ts";

const tableNames = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type = 'table'`;
  return new Set(rows.map((r) => r.name));
});

/** Every schema object the app made, by type and name: SQLite's own and FTS5's shadow tables aside. */
const objects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ type: string; name: string }>`SELECT type, name FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' AND NOT (type = 'table' AND name GLOB '*_search_*')
    ORDER BY type, name`;
  return rows.map((r) => `${r.type} ${r.name}`);
});

const applied = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ migration_id: number; name: string }>`SELECT migration_id, name
    FROM ${sql(MIGRATIONS_TABLE)} ORDER BY migration_id`;
});

/** Every migration of the production registry, as `[id, name]`, in order. */
const everyMigration = Object.keys(migrations)
  .toSorted()
  .map((key) => [Number(key.slice(0, 4)), key.slice(5)] as const);

const storedMessage = (parts: ReadonlyArray<unknown>) => JSON.stringify({ parts });

const tempDir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-baseline-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

describe("migration ordering gate", () => {
  const memory = SqliteClient.layer({ filename: ":memory:" });

  it.effect("the production registry is the baseline, then contiguous ids", () =>
    Effect.gen(function* () {
      const resolved = yield* migrationLoader(migrations);
      expect(resolved.map(([id, name]) => [id, name])).toEqual([
        [1, "baseline"],
        [2, "merge_freezes"],
        [3, "message_receipts"],
        [4, "merge_fences"],
        [5, "usage_limit_history"],
        [6, "message_parts"],
        [7, "hosts"],
        [8, "actor_events"],
        [9, "queue_actor"],
        [10, "person_settings"],
        [11, "wait_person"],
        [12, "user_messages"],
        [13, "actor_names"],
        [14, "folder_trust"],
        [15, "private_readers"],
        [16, "workspace_holders"],
        [17, "project_origins"],
        [18, "dream_cursors"],
        [19, "graduated_settings"],
        [20, "wait_wakes"],
        [21, "shared_log"],
        [22, "shared_reads"],
        [23, "shared_log_cause"],
        [24, "usage_every_agent"],
        [25, "pr_merge_decisions"],
        [26, "pr_merge_requests"],
        [27, "merge_writer_cutover"],
        [28, "pr_creations"],
        [29, "default_attempts"],
        [30, "default_periods"],
        [31, "withdrawal_outcomes"],
        [32, "side_chats"],
        [33, "side_answers"],
        [34, "thread_words"],
        [35, "words_sources"],
        [36, "own_stages"],
        [37, "open_turns"],
        [38, "message_progress"],
      ]);
    }).pipe(
      Effect.provide(SqliteMigrator.layer(migratorOptions({})).pipe(Layer.provideMerge(memory))),
    ),
  );

  for (const [label, record, message] of [
    ["a gap", { "0001_first": Effect.void, "0003_third": Effect.void }, /contiguous/],
    ["a duplicate id", { "0001_first": Effect.void, "0001_other": Effect.void }, /contiguous/],
    ["a malformed key", { first: Effect.void }, /Invalid migration key/],
    ["an id starting at zero", { "0000_first": Effect.void }, /contiguous/],
  ] as const) {
    it.effect(`rejects ${label} before running migrations`, () =>
      Effect.gen(function* () {
        const error = yield* SqliteMigrator.run(migratorOptions(record)).pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "MigrationError", kind: "BadState" });
        expect(error.message).toMatch(message);
        expect(yield* applied).toEqual([]);
      }).pipe(Effect.provide(memory)),
    );
  }

  it.effect("rejects a late lower id instead of silently skipping it or running later ids", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const late = {
        "0001_first": Effect.void,
        "0002_late": sql`CREATE TABLE late (id INTEGER)`.pipe(Effect.asVoid),
        "0003_third": Effect.void,
        "0004_next": sql`CREATE TABLE next (id INTEGER)`.pipe(Effect.asVoid),
      };
      yield* SqliteMigrator.run({
        loader: SqliteMigrator.fromRecord({
          "0001_first": late["0001_first"],
          "0003_third": late["0003_third"],
        }),
        table: MIGRATIONS_TABLE,
      });
      const error = yield* SqliteMigrator.run(migratorOptions(late)).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "MigrationError",
        kind: "BadState",
        message: expect.stringContaining(
          "2_late was not applied, but the database is already at 3",
        ),
      });
      expect(error.message).toContain(
        "appending a repair migration alone will still fail this check",
      );
      expect((yield* tableNames).has("late")).toBe(false);
      expect((yield* tableNames).has("next")).toBe(false);
      expect((yield* applied).map((row) => row.migration_id)).toEqual([1, 3]);
    }).pipe(Effect.provide(memory)),
  );

  it.effect("rejects reuse of an applied id by a differently named migration", () =>
    Effect.gen(function* () {
      yield* SqliteMigrator.run(migratorOptions({ "0001_first": Effect.void }));
      const error = yield* SqliteMigrator.run(migratorOptions({ "0001_other": Effect.void })).pipe(
        Effect.flip,
      );
      expect(error).toMatchObject({
        _tag: "MigrationError",
        kind: "BadState",
        message: expect.stringContaining("1_other conflicts with applied migration 1_first"),
      });
    }).pipe(Effect.provide(memory)),
  );
});

describe("the baseline", () => {
  it.effect("creates the 1.0 schema whole and records itself as migration 1", () =>
    Effect.gen(function* () {
      expect(yield* objects).toEqual([
        "index actor_events_actor",
        "index actor_events_thread",
        "index closed_messages_turn",
        "index closed_turns_started",
        "index closed_turns_thread",
        "index draft_stashes_thread",
        "index dreams_workspace",
        "index message_parts_thread_type",
        "index message_receipts_pending",
        "index message_receipts_responses",
        "index messages_progress",
        "index messages_search_pending",
        "index messages_thread_rev",
        "index messages_thread_seq",
        "index messages_thread_user",
        "index messages_turn",
        "index orchestration_events_workspace",
        "index pr_creations_withdrawn",
        "index pr_merge_requests_pr",
        "index session_leases_host",
        "index shared_log_body",
        "index shared_log_path",
        "index side_answers_started",
        "index side_answers_thread",
        "index thread_outputs_at",
        "index thread_wakes_thread",
        "index threads_host",
        "index turns_open",
        "index turns_started",
        "index turns_thread",
        "index turns_thread_usage",
        "index usage_credit_history_bucket",
        "index usage_limit_history_bucket",
        "index wait_items_open",
        "index wait_items_wakes",
        "index worker_reports_interface",
        "index worker_reports_thread",
        "index worker_reports_workspace",
        "table actor_events",
        "table automatic_dream",
        "table closed_messages",
        "table closed_threads",
        "table closed_turns",
        "table draft_stashes",
        "table dream_cursors",
        "table dream_watermarks",
        "table dreams",
        "table feature_cards",
        "table feed_revision",
        "table helper_events",
        "table helper_outputs",
        "table helper_usage",
        "table hosts",
        "table labels",
        "table local_checks",
        "table merge_fences",
        "table merge_freezes",
        "table message_parts",
        "table message_progress",
        "table message_receipts",
        "table message_search",
        "table messages",
        "table orchestration_events",
        "table orchestration_outbox",
        "table palettes",
        "table pending_requests",
        "table person_settings",
        "table pr_creations",
        "table pr_merge_decision_marks",
        "table pr_merge_decisions",
        "table pr_merge_landed",
        "table pr_merge_requests",
        "table private_readers",
        "table profiles",
        "table projects",
        "table queue_items",
        "table removed_texts",
        "table schema_migrations",
        "table session_leases",
        "table settings",
        "table settings_audit",
        "table shared_log",
        "table shared_reads",
        "table side_answers",
        "table side_chats",
        "table tasks",
        "table thread_outputs",
        "table thread_plans",
        "table thread_title_search",
        "table thread_wakes",
        "table thread_words",
        "table threads",
        "table threads_version",
        "table turns",
        "table usage_credit_history",
        "table usage_limit_history",
        "table usage_limits",
        "table wait_items",
        "table wait_wake_stops",
        "table words_for_later",
        "table worker_reports",
        "table workspace_acts",
        "table workspace_holders",
        "table workspaces",
        "trigger closed_messages_usage_insert",
        "trigger closed_messages_usage_update",
        "trigger helper_outputs_request_deleted",
        "trigger messages_parts_delete",
        "trigger messages_parts_insert",
        "trigger messages_parts_update",
        "trigger messages_progress_over",
        "trigger messages_search_delete",
        "trigger messages_search_insert",
        "trigger messages_search_update",
        "trigger messages_usage_insert",
        "trigger messages_usage_update",
        "trigger pr_default_withdraw",
        "trigger pr_default_withdrawn",
        "trigger pr_merge_requests_end",
        "trigger pr_withdrawal_landed",
        "trigger threads_search_delete",
        "trigger threads_search_insert",
        "trigger threads_search_update",
        "trigger threads_version_delete",
        "trigger threads_version_insert",
        "trigger threads_version_update",
        "trigger workspace_merge_off",
        "trigger workspace_merge_period",
        "view thread_messages",
      ]);
      expect((yield* applied).map((row) => [row.migration_id, row.name])).toEqual(everyMigration);
      const sql = yield* SqlClient.SqlClient;
      expect(yield* sql`SELECT id, rev FROM feed_revision`).toEqual([{ id: 0, rev: 0 }]);
      expect(yield* sql`SELECT id, length(token) AS bytes FROM threads_version`).toEqual([
        { id: 0, bytes: 16 },
      ]);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("runs once: a reopened database keeps its rows and runs nothing again", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "gram.db");
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* store.ensureProject({ root: "/invented/baseline", name: "baseline" });
      }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        expect((yield* store.listProjects).map((p) => p.root)).toEqual(["/invented/baseline"]);
        expect((yield* applied).map((row) => row.name)).toEqual(
          everyMigration.map(([, name]) => name),
        );
      }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
    }),
  );

  it.effect("upgrades the previous 0002 database to receipts without replacing existing data", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "upgrade-receipts.db");
      const open = (record: Parameters<typeof migratorOptions>[0]) =>
        SqliteMigrator.layer(migratorOptions(record)).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: file })),
        );
      const previous = {
        "0001_baseline": migrations["0001_baseline"],
        "0002_merge_freezes": migrations["0002_merge_freezes"],
      };
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO projects(id, root, name) VALUES ('prior-project', '/synthetic/upgrade', 'before receipts')`;
        expect((yield* applied).map((row) => row.migration_id)).toEqual([1, 2]);
        expect(yield* sql`SELECT name FROM sqlite_master WHERE name = 'message_receipts'`).toEqual(
          [],
        );
      }).pipe(Effect.provide(open(previous)));
      for (let reopen = 0; reopen < 2; reopen++) {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(yield* sql`SELECT id, name FROM projects`).toEqual([
            { id: "prior-project", name: "before receipts" },
          ]);
          expect((yield* applied).map((row) => [row.migration_id, row.name])).toEqual(
            everyMigration,
          );
          // A closed thread has no live row, but must retain its permanent safety identity.
          if (reopen === 0) {
            yield* sql`INSERT INTO message_receipts(thread_id, client_message_id, fingerprint, retired)
              VALUES ('closed-thread', 'old-client-id', 'synthetic', 1)`;
          }
          expect(yield* sql`SELECT client_message_id, retired FROM message_receipts`).toEqual([
            { client_message_id: "old-client-id", retired: 1 },
          ]);
        }).pipe(Effect.provide(open(migrations)));
      }
    }),
  );

  it.effect(
    "upgrades the previous 0003 database to merge fences and preserves its data on reopen",
    () =>
      Effect.gen(function* () {
        const file = join(yield* tempDir, "previous-to-fences.db");
        const closed = Schema.decodeUnknownSync(Thread)({
          id: "closed-worker",
          projectId: "upgrade-project",
          title: "prior closed worker",
          userNamed: false,
          model: { agent: "claude", model: "synthetic" },
          mode: "default",
          checkout: { kind: "main", path: "/invented/previous-schema" },
          labels: [],
          pinned: false,
          parked: false,
          unread: false,
          createdAt: 1,
          lastActivityAt: 1,
        });
        const fence = {
          key: "synthetic-base",
          moved: [],
          pending: {
            pr: { repo: "example/project", number: 5 },
            threadId: "upgrade-worker" as ThreadId,
            head: "expected-head",
            tip: "checked-tip",
            at: 1,
          },
        };
        const entries = Object.entries(migrations);
        // By name, not position: later migrations append after it.
        const index = entries.findIndex(([key]) => /^\d+_merge_fences$/.test(key));
        expect(index).toBeGreaterThan(0);
        const previous = Object.fromEntries(entries.slice(0, index));
        const previousId = Number(entries[index]![0].split("_")[0]) - 1;
        const open = (record: Parameters<typeof migratorOptions>[0]) =>
          SqliteMigrator.layer(migratorOptions(record)).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: file })),
          );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect((yield* applied).at(-1)?.migration_id).toBe(previousId);
          expect((yield* tableNames).has("merge_fences")).toBe(false);
          yield* sql`INSERT INTO projects (id, root, name) VALUES ('upgrade-project', '/invented/previous-schema', 'preserved')`;
          yield* sql`INSERT INTO local_checks (key, data) VALUES ('older-pass', '{"synthetic":"retained"}')`;
          yield* sql`INSERT INTO closed_threads(thread_id, closed_at, data)
            VALUES (${closed.id}, 1, ${JSON.stringify(closed)})`;
          yield* sql`INSERT INTO message_receipts(thread_id, client_message_id, fingerprint, retired)
            VALUES ('closed-worker', 'prior-retry', 'synthetic-prior-receipt', 1)`;
        }).pipe(Effect.provide(open(previous)));
        for (let reopen = 0; reopen < 2; reopen++) {
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            expect((yield* applied).map((r) => [r.migration_id, r.name])).toEqual(
              entries.map(([key]) => {
                const [id, ...name] = key.split("_");
                return [Number(id), name.join("_")];
              }),
            );
            expect(
              yield* sql`SELECT root, name FROM projects WHERE id = 'upgrade-project'`,
            ).toEqual([{ root: "/invented/previous-schema", name: "preserved" }]);
            expect(yield* sql`SELECT data FROM local_checks WHERE key = 'older-pass'`).toEqual([
              { data: '{"synthetic":"retained"}' },
            ]);
            expect(
              yield* sql`SELECT client_message_id, fingerprint, retired FROM message_receipts`,
            ).toEqual([
              {
                client_message_id: "prior-retry",
                fingerprint: "synthetic-prior-receipt",
                retired: 1,
              },
            ]);
            expect((yield* tableNames).has("merge_fences")).toBe(true);
            const store = yield* ThreadStore;
            if (reopen === 0) yield* store.putMergeFence(fence);
            expect(yield* store.listMergeFences).toEqual([fence]);
          }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
        }
      }),
  );

  it.effect(
    "a reopened database keeps unresolved fences and moved tips independently of threads",
    () =>
      Effect.gen(function* () {
        const file = join(yield* tempDir, "fences.db");
        const record = {
          key: "example/project\u0000main",
          moved: ["old-tip"],
          pending: {
            pr: { repo: "example/project", number: 5 },
            head: "expected-head",
            threadId: "invented-worker" as ThreadId,
            tip: "checked-tip",
            at: 1,
          },
        };
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          yield* store.putMergeFence(record);
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          expect(yield* store.listMergeFences).toEqual([record]);
          yield* store.putMergeFence({
            key: record.key,
            moved: [...record.moved, record.pending.tip],
          });
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          expect(yield* store.listMergeFences).toEqual([
            { key: record.key, moved: ["old-tip", "checked-tip"] },
          ]);
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      }),
  );

  it.effect("upgrades the previous 0004 database to limit history, keeping kept readings", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "previous-to-limit-history.db");
      const entries = Object.entries(migrations);
      const index = entries.findIndex(([key]) => /^\d+_usage_limit_history$/.test(key));
      expect(index).toBeGreaterThan(0);
      const previous = Object.fromEntries(entries.slice(0, index));
      const open = (record: Parameters<typeof migratorOptions>[0]) =>
        SqliteMigrator.layer(migratorOptions(record)).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: file })),
        );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect((yield* applied).at(-1)?.name).toBe("merge_fences");
        expect((yield* tableNames).has("usage_limit_history")).toBe(false);
        yield* sql`INSERT INTO usage_limits (key, data) VALUES ('codex//five_hour', '{"synthetic":true}')`;
        // What 0003 and 0004 keep, so an edit to 0005 that touched their tables would fail here.
        yield* sql`INSERT INTO message_receipts(thread_id, client_message_id, fingerprint, retired)
          VALUES ('synthetic-thread', 'synthetic-client-id', 'synthetic-print', 1)`;
        yield* sql`INSERT INTO merge_fences (key, data) VALUES ('synthetic-base', '{"synthetic":true}')`;
      }).pipe(Effect.provide(open(previous)));
      for (let reopen = 0; reopen < 2; reopen++) {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect((yield* applied).map((row) => row.name).slice(3)).toEqual(
            everyMigration.slice(3).map(([, name]) => name),
          );
          expect(yield* sql`SELECT key, data FROM usage_limits`).toEqual([
            { key: "codex//five_hour", data: '{"synthetic":true}' },
          ]);
          expect(
            yield* sql`SELECT thread_id, client_message_id, fingerprint, retired FROM message_receipts`,
          ).toEqual([
            {
              thread_id: "synthetic-thread",
              client_message_id: "synthetic-client-id",
              fingerprint: "synthetic-print",
              retired: 1,
            },
          ]);
          expect(yield* sql`SELECT key, launch AS data FROM merge_fences`).toEqual([
            { key: "synthetic-base", data: '{"synthetic":true}' },
          ]);
          if (reopen === 0) {
            yield* sql`INSERT INTO usage_limit_history
              (agent, limit_window, bucket, window_id, utilization, peak, resets_at)
              VALUES ('codex', 'five_hour', 900000, 1, 0.4, 0.5, NULL)`;
            yield* sql`INSERT INTO usage_credit_history (agent, bucket, balance, spent, added)
              VALUES ('codex', 900000, 1250, 0, 0)`;
          }
          expect(
            yield* sql`SELECT agent, limit_window, bucket, utilization, peak, resets_at
            FROM usage_limit_history`,
          ).toEqual([
            {
              agent: "codex",
              limit_window: "five_hour",
              bucket: 900000,
              utilization: 0.4,
              peak: 0.5,
              resets_at: null,
            },
          ]);
          expect(yield* sql`SELECT agent, bucket, balance FROM usage_credit_history`).toEqual([
            { agent: "codex", bucket: 900000, balance: 1250 },
          ]);
        }).pipe(Effect.provide(open(migrations)));
      }
    }),
  );

  it.effect("upgrades the previous 0005 database to part types, indexing its stored messages", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "previous-to-message-parts.db");
      const entries = Object.entries(migrations);
      const index = entries.findIndex(([key]) => /^\d+_message_parts$/.test(key));
      expect(index).toBeGreaterThan(0);
      const previous = Object.fromEntries(entries.slice(0, index));
      const open = (record: Parameters<typeof migratorOptions>[0]) =>
        SqliteMigrator.layer(migratorOptions(record)).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: file })),
        );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        expect((yield* tableNames).has("message_parts")).toBe(false);
        yield* sql`INSERT INTO projects(id, root, name) VALUES ('p', '/synthetic/parts', 'parts')`;
        yield* sql`INSERT INTO threads(id, project_id, created_at, last_activity_at, data)
          VALUES ('t', 'p', 0, 0, '{}')`;
        yield* sql`INSERT INTO messages(thread_id, id, seq, role, message) VALUES
          ('t', 'u1', 1, 'user', ${storedMessage([{ type: "text" }, { type: "file" }, { type: "file" }])}),
          ('t', 'a1', 2, 'assistant', ${storedMessage([{ type: "data-handoff" }])}),
          ('t', 'bad', 3, 'assistant', 'not json')`;
      }).pipe(Effect.provide(open(previous)));
      for (let reopen = 0; reopen < 2; reopen++) {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect((yield* applied).map((row) => row.name)).toContain("message_parts");
          expect(
            yield* sql`SELECT m.id, p.type FROM message_parts p
              JOIN messages m ON m.rowid = p.message_rowid ORDER BY m.seq, p.type`,
          ).toEqual([
            { id: "u1", type: "file" },
            { id: "u1", type: "text" },
            { id: "a1", type: "data-handoff" },
          ]);
        }).pipe(Effect.provide(open(migrations)));
      }
    }),
  );

  it.effect("upgrades a 1.24.0 database, whose 0009 was user_messages, and keeps its rows", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "release-1-24.db");
      const open = (record: Parameters<typeof migratorOptions>[0]) =>
        SqliteMigrator.layer(migratorOptions(record)).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: file })),
        );
      const release = {
        "0001_baseline": migrations["0001_baseline"],
        "0002_merge_freezes": migrations["0002_merge_freezes"],
        "0003_message_receipts": migrations["0003_message_receipts"],
        "0004_merge_fences": migrations["0004_merge_fences"],
        "0005_usage_limit_history": migrations["0005_usage_limit_history"],
        "0006_message_parts": migrations["0006_message_parts"],
        "0007_hosts": migrations["0007_hosts"],
        "0008_actor_events": migrations["0008_actor_events"],
        "0009_user_messages": migrations["0012_user_messages"],
      };
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO projects(id, root, name) VALUES ('released', '/synthetic/release', 'from 1.24.0')`;
        expect((yield* applied).at(-1)).toEqual({ migration_id: 9, name: "user_messages" });
      }).pipe(Effect.provide(open(release)));
      for (let reopen = 0; reopen < 2; reopen++) {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(yield* sql`SELECT id, name FROM projects`).toEqual([
            { id: "released", name: "from 1.24.0" },
          ]);
          expect((yield* applied).slice(8).map((row) => [row.migration_id, row.name])).toEqual(
            everyMigration.slice(8),
          );
          expect(
            yield* sql`SELECT name FROM sqlite_master WHERE name = 'messages_thread_user'`,
          ).toEqual([{ name: "messages_thread_user" }]);
        }).pipe(Effect.provide(open(migrations)));
      }
    }),
  );

  it.effect("takes a 1.x migration appended after it, once, on a database it made", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "gram.db");
      const open = (record: Parameters<typeof migratorOptions>[0]) =>
        SqliteMigrator.layer(migratorOptions(record)).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: file })),
        );
      yield* Effect.void.pipe(Effect.provide(open(migrations)));
      // The next free id, whatever the registry has grown to, so this outlives each new migration.
      const shipped = Object.keys(migrations).map((key) => {
        const [id, ...name] = key.split("_");
        return [Number(id), name.join("_")] as const;
      });
      const nextId = shipped.length + 1;
      const next = {
        ...migrations,
        [`${String(nextId).padStart(4, "0")}_example`]: Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`ALTER TABLE projects ADD COLUMN example TEXT`;
        }),
      };
      for (let reopen = 0; reopen < 2; reopen++) {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const columns = yield* sql<{
            name: string;
          }>`SELECT name FROM pragma_table_info('projects')`;
          expect(columns.map((c) => c.name)).toContain("example");
          expect((yield* applied).map((row) => [row.migration_id, row.name])).toEqual([
            ...shipped,
            [nextId, "example"],
          ]);
        }).pipe(Effect.provide(open(next)));
      }
    }),
  );
  it.effect(
    "starts each workspace's memory updates from the upgrade, past what it already had",
    () =>
      Effect.gen(function* () {
        const file = join(yield* tempDir, "previous-to-dream-cursors.db");
        const entries = Object.entries(migrations);
        const index = entries.findIndex(([key]) => /^\d+_dream_cursors$/.test(key));
        expect(index).toBeGreaterThan(0);
        const open = (record: Parameters<typeof migratorOptions>[0]) =>
          SqliteMigrator.layer(migratorOptions(record)).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: file })),
          );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          for (const id of ["w-busy", "w-quiet"]) {
            yield* sql`INSERT INTO workspaces (id, created_at, data) VALUES (${id}, 1, '{}')`;
          }
          for (let n = 0; n < 3; n++) {
            yield* sql`INSERT INTO worker_reports (thread_id, workspace_id, at, data)
            VALUES ('t-1', 'w-busy', 1, '{}')`;
            yield* sql`INSERT INTO orchestration_events (workspace_id, at, kind, data)
            VALUES ('w-busy', 1, 'merge', '{}')`;
          }
        }).pipe(Effect.provide(open(Object.fromEntries(entries.slice(0, index)))));
        const before = Date.now();
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{ workspace_id: string; data: string }>`SELECT workspace_id, data
          FROM dream_cursors ORDER BY workspace_id`;
          const cursors = Object.fromEntries(
            rows.map((row) => [row.workspace_id, JSON.parse(row.data) as Record<string, number>]),
          );
          // The backlog is dropped: what was there before the upgrade is never read.
          expect(cursors["w-busy"]).toMatchObject({ reportSeq: 3, eventSeq: 3 });
          expect(cursors["w-quiet"]).toMatchObject({ reportSeq: 0, eventSeq: 0 });
          expect(cursors["w-busy"]!["at"]).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
        }).pipe(Effect.provide(open(migrations)));
      }),
  );

  it.effect("upgrades a database with workspaces to an empty shared log each numbers from 1", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "previous-to-shared-log.db");
      const entries = Object.entries(migrations);
      const index = entries.findIndex(([key]) => /^\d+_shared_log$/.test(key));
      expect(index).toBeGreaterThan(0);
      const open = (record: Parameters<typeof migratorOptions>[0]) =>
        SqliteMigrator.layer(migratorOptions(record)).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: file })),
        );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        for (const id of ["w-a", "w-b"])
          yield* sql`INSERT INTO workspaces (id, created_at, data) VALUES (${id}, 1, '{}')`;
      }).pipe(Effect.provide(open(Object.fromEntries(entries.slice(0, index)))));
      for (let reopen = 0; reopen < 2; reopen++) {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(yield* sql`SELECT id FROM workspaces ORDER BY id`).toEqual([
            { id: "w-a" },
            { id: "w-b" },
          ]);
          const log = sharedLog(sql);
          const change = {
            path: "notes.md",
            sha256: "a".repeat(64),
            size: 1,
            at: 1,
            hostId: undefined,
            threadId: undefined,
            conflict: false,
            refused: false,
            kept: false,
          };
          // Each workspace counts its own versions, and a delete keeps no hash.
          const a = WorkspaceId.make("w-a");
          const b = WorkspaceId.make("w-b");
          const first = reopen * 2;
          expect(yield* log.append(a, change)).toBe(first + 1);
          expect(yield* log.append(a, { ...change, sha256: undefined, size: 0 })).toBe(first + 2);
          expect(yield* log.append(b, change)).toBe(reopen + 1);
          expect((yield* log.latest(a)).get("notes.md")?.sha256).toBeUndefined();
          expect(yield* log.last(b)).toBe(reopen + 1);
        }).pipe(Effect.provide(open(migrations)));
      }
    }),
  );

  it.effect("upgrades the database before a wait item named a person: each is for anyone", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "previous-to-wait-person.db");
      const entries = Object.entries(migrations);
      const index = entries.findIndex(([key]) => /^\d+_wait_person$/.test(key));
      expect(index).toBeGreaterThan(0);
      const open = (record: Parameters<typeof migratorOptions>[0]) =>
        SqliteMigrator.layer(migratorOptions(record)).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename: file })),
        );
      const item = JSON.stringify({ id: "w-1", kind: "draft", title: "T", source: "agent" });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO wait_items (thread_id, id, created_at, item)
          VALUES ('t-1', 'w-1', 1, ${item})`;
      }).pipe(Effect.provide(open(Object.fromEntries(entries.slice(0, index)))));
      for (let reopen = 0; reopen < 2; reopen++) {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(yield* sql`SELECT thread_id, id, person, item FROM wait_items`).toEqual([
            { thread_id: "t-1", id: "w-1", person: null, item },
          ]);
        }).pipe(Effect.provide(open(migrations)));
      }
    }),
  );
  it.effect(
    "upgrades the database before a person's own settings: the saved pane grid is the local person's",
    () =>
      Effect.gen(function* () {
        const file = join(yield* tempDir, "previous-to-person-settings.db");
        const entries = Object.entries(migrations);
        // By name, not position: later migrations append after it.
        const index = entries.findIndex(([key]) => /^\d+_person_settings$/.test(key));
        expect(index).toBeGreaterThan(0);
        const previous = Object.fromEntries(entries.slice(0, index));
        const open = (record: Parameters<typeof migratorOptions>[0]) =>
          SqliteMigrator.layer(migratorOptions(record)).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: file })),
          );
        const grid = { preset: "2c", panes: ["t-left", "t-right"], colFr: [2, 1], focused: 1 };
        const saved = JSON.stringify({
          ...Schema.encodeSync(Settings)(DEFAULT_SETTINGS),
          layout: { grid, focusMode: true },
        });
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect((yield* tableNames).has("person_settings")).toBe(false);
          yield* sql`INSERT INTO settings (key, value) VALUES ('app', ${saved})`;
        }).pipe(Effect.provide(open(previous)));
        for (let reopen = 0; reopen < 2; reopen++) {
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            // The shared row is as it was, and the grid is now the local person's own.
            expect(yield* sql`SELECT value FROM settings WHERE key = 'app'`).toEqual([
              { value: saved },
            ]);
            expect(yield* sql`SELECT person, key, value FROM person_settings`).toEqual([
              { person: "local", key: "layout.grid", value: JSON.stringify(grid) },
            ]);
          }).pipe(Effect.provide(open(migrations)));
        }
        // The app reads it back as the desktop's one person, and nobody else is given it.
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          expect((yield* store.getSettingsFor(LOCAL_PERSON)).layout).toEqual({
            grid,
            focusMode: true,
          });
          expect((yield* store.getSettingsFor(personKey("someone-else"))).layout).toEqual({
            focusMode: true,
          });
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      }),
  );
  it.effect(
    "upgrades the database before graduated settings: a stored experimental choice keeps its value",
    () =>
      Effect.gen(function* () {
        const file = join(yield* tempDir, "previous-to-graduated-settings.db");
        const entries = Object.entries(migrations);
        // By name, not position: later migrations append after it.
        const index = entries.findIndex(([key]) => /^\d+_graduated_settings$/.test(key));
        expect(index).toBeGreaterThan(0);
        const previous = Object.fromEntries(entries.slice(0, index));
        const open = (record: Parameters<typeof migratorOptions>[0]) =>
          SqliteMigrator.layer(migratorOptions(record)).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: file })),
          );
        const encoded = Schema.encodeSync(Settings)(DEFAULT_SETTINGS);
        const saved = JSON.stringify({
          ...encoded,
          experimental: { voiceInput: false, embedding: true },
          voice: { mode: "live" },
        });
        const supplied = JSON.stringify({ experimental: { voiceInput: true } });
        const aside = JSON.stringify({ experimental: { embedding: true } });
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO settings (key, value) VALUES ('app', ${saved})`;
          yield* sql`INSERT INTO settings (key, value) VALUES ('supplied', ${supplied})`;
          yield* sql`INSERT INTO settings (key, value) VALUES ('app.unreadable.1', ${aside})`;
        }).pipe(Effect.provide(open(previous)));
        for (let reopen = 0; reopen < 2; reopen++) {
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<{ key: string; value: string }>`SELECT key, value
              FROM settings ORDER BY key`;
            expect(rows.map((row) => [row.key, JSON.parse(row.value)])).toEqual([
              // The shared row: dictation turned off stays off, hosted features on stay on.
              [
                "app",
                { ...encoded, voice: { enabled: false, mode: "live" }, hosting: { enabled: true } },
              ],
              // A row set aside is the user's to recover as it was.
              ["app.unreadable.1", { experimental: { embedding: true } }],
              ["supplied", { voice: { enabled: true } }],
            ]);
          }).pipe(Effect.provide(open(migrations)));
        }
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const settings = yield* store.getSettings;
          expect(settings.voice).toEqual({ enabled: true, mode: "live" });
          expect(settings.hosting).toEqual({ enabled: true });
          expect(settings).not.toHaveProperty("experimental");
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      }),
  );
  it.effect(
    "takes an older build's later choice over what this build stored, after a rollback and back",
    () =>
      Effect.gen(function* () {
        const encoded = Schema.encodeSync(Settings)(DEFAULT_SETTINGS);
        // An older build run on this data keeps `hosting` and `voice.enabled` as keys it doesn't
        // know, and writes the old names when its switches change.
        for (const [name, stale, later] of [
          ["turned-off", true, false],
          ["turned-on", false, true],
        ] as const) {
          const file = join(yield* tempDir, `rollback-${name}.db`);
          const open = SqliteMigrator.layer(migratorOptions(migrations)).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: file })),
          );
          const written = JSON.stringify({
            ...encoded,
            hosting: { enabled: stale },
            voice: { enabled: stale, mode: "live" },
            experimental: { embedding: later, voiceInput: later },
          });
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`INSERT INTO settings (key, value) VALUES ('app', ${written})`;
          }).pipe(Effect.provide(open));
          yield* Effect.gen(function* () {
            const store = yield* ThreadStore;
            const read = yield* store.getSettings;
            expect(embeddingOn(read), name).toBe(later);
            expect(read.voice).toEqual({ enabled: later, mode: "live" });
            expect(read).not.toHaveProperty("experimental");
            // This build's next write drops the old names, so they can't reassert themselves.
            yield* store.updateSettings(
              (settings) => applySettingsPatch(settings, { logLevel: "debug" }),
              [["logLevel"]],
            );
          }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<{
              value: string;
            }>`SELECT value FROM settings WHERE key = 'app'`;
            const row = JSON.parse(rows[0]!.value) as Record<string, unknown>;
            expect(row).not.toHaveProperty("experimental");
            expect(row["hosting"]).toEqual({ enabled: later });
          }).pipe(Effect.provide(open));
        }
      }),
  );
  it.effect("never takes the hosted features switch from what is supplied, by either name", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "supplied-hosting.db");
      const open = SqliteMigrator.layer(migratorOptions(migrations)).pipe(
        Layer.provideMerge(SqliteClient.layer({ filename: file })),
      );
      const encoded = Schema.encodeSync(Settings)(DEFAULT_SETTINGS);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO settings (key, value) VALUES ('app', ${JSON.stringify({ ...encoded, hosting: { enabled: true } })})`;
        // Neither HTTP route lets one be supplied; a row holding one anyway is never applied.
        yield* sql`INSERT INTO settings (key, value) VALUES ('supplied', ${JSON.stringify({
          hosting: { enabled: false },
          experimental: { embedding: false, voiceInput: false },
          logLevel: "warn",
        })})`;
      }).pipe(Effect.provide(open));
      yield* Effect.gen(function* () {
        const store = yield* ThreadStore;
        const read = yield* store.getSettings;
        expect(embeddingOn(read)).toBe(true);
        expect(read.logLevel).toBe("warn");
        expect(read.voice?.enabled).toBe(false);
      }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
    }),
  );
  it.effect("upgrades settings with nothing experimental, or a row it can't read, unchanged", () =>
    Effect.gen(function* () {
      const entries = Object.entries(migrations);
      const index = entries.findIndex(([key]) => /^\d+_graduated_settings$/.test(key));
      const previous = Object.fromEntries(entries.slice(0, index));
      for (const [name, value] of [
        ["none", JSON.stringify({ voice: { mode: "live" } })],
        ["unreadable", "{not json"],
      ] as const) {
        const file = join(yield* tempDir, `graduated-settings-${name}.db`);
        const open = (record: Parameters<typeof migratorOptions>[0]) =>
          SqliteMigrator.layer(migratorOptions(record)).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: file })),
          );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO settings (key, value) VALUES ('app', ${value})`;
        }).pipe(Effect.provide(open(previous)));
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(yield* sql`SELECT value FROM settings WHERE key = 'app'`).toEqual([{ value }]);
        }).pipe(Effect.provide(open(migrations)));
      }
    }),
  );
  it.effect("upgrades a database with no saved grid, or a row it can't read, to no rows", () =>
    Effect.gen(function* () {
      const entries = Object.entries(migrations);
      const index = entries.findIndex(([key]) => /^\d+_person_settings$/.test(key));
      const previous = Object.fromEntries(entries.slice(0, index));
      for (const [name, value] of [
        ["none", JSON.stringify({ layout: { focusMode: true } })],
        ["unreadable", "{not json"],
        ["cleared", JSON.stringify({ layout: { grid: null } })],
      ] as const) {
        const file = join(yield* tempDir, `person-settings-${name}.db`);
        const open = (record: Parameters<typeof migratorOptions>[0]) =>
          SqliteMigrator.layer(migratorOptions(record)).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: file })),
          );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO settings (key, value) VALUES ('app', ${value})`;
        }).pipe(Effect.provide(open(previous)));
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(yield* sql`SELECT person FROM person_settings`).toEqual([]);
        }).pipe(Effect.provide(open(migrations)));
      }
    }),
  );
  it.effect(
    "upgrades the database before hosts: every thread is on this machine: every thread is on this machine",
    () =>
      Effect.gen(function* () {
        const file = join(yield* tempDir, "previous-to-hosts.db");
        const entries = Object.entries(migrations);
        // By name, not position: later migrations append after it.
        const index = entries.findIndex(([key]) => /^\d+_hosts$/.test(key));
        expect(index).toBeGreaterThan(0);
        const previous = Object.fromEntries(entries.slice(0, index));
        const open = (record: Parameters<typeof migratorOptions>[0]) =>
          SqliteMigrator.layer(migratorOptions(record)).pipe(
            Layer.provideMerge(SqliteClient.layer({ filename: file })),
          );
        const prior = Schema.decodeUnknownSync(Thread)({
          id: "prior-thread",
          projectId: "hosts-project",
          title: "written before hosts",
          userNamed: false,
          model: { agent: "claude", model: "synthetic" },
          mode: "default",
          checkout: { kind: "main", path: "/invented/before-hosts" },
          labels: [],
          pinned: false,
          parked: false,
          unread: false,
          createdAt: 1,
          lastActivityAt: 1,
        });
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect((yield* tableNames).has("hosts")).toBe(false);
          yield* sql`INSERT INTO projects (id, root, name) VALUES ('hosts-project', '/invented/before-hosts', 'kept')`;
          yield* sql`INSERT INTO threads (id, project_id, created_at, last_activity_at, data)
          VALUES (${prior.id}, 'hosts-project', 1, 1, ${JSON.stringify(prior)})`;
        }).pipe(Effect.provide(open(previous)));
        for (let reopen = 0; reopen < 2; reopen++) {
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            expect((yield* applied).at(-1)?.name).toBe(entries.at(-1)![0].replace(/^\d+_/, ""));
            expect(yield* sql`SELECT id, host_id FROM threads ORDER BY id`).toEqual(
              reopen === 0
                ? [{ id: "prior-thread", host_id: "local" }]
                : [
                    { id: "prior-thread", host_id: "local" },
                    { id: "remote-thread", host_id: "tower" },
                  ],
            );
            const store = yield* ThreadStore;
            const read = yield* store.getThread(prior.id);
            expect(read.checkout).toEqual({ kind: "main", path: "/invented/before-hosts" });
            if (reopen === 0) {
              // A checkout on another machine projects its host into the column; one with none stays local.
              yield* store.insertThread({
                ...prior,
                id: "remote-thread" as ThreadId,
                checkout: { kind: "main", path: "/invented/on-tower", hostId: "tower" as HostId },
              });
              yield* sql`INSERT INTO session_leases (thread_id, host_id, epoch, leased_at)
              VALUES ('remote-thread', 'tower', 1, 1)`;
            }
            expect(
              yield* sql`SELECT thread_id, host_id, epoch FROM session_leases ORDER BY thread_id`,
            ).toEqual([{ thread_id: "remote-thread", host_id: "tower", epoch: 1 }]);
          }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
        }
      }),
  );
});
