import { Thread, type ThreadId } from "@gram/contracts";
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
import { migrations, migratorOptions } from "./migrations.ts";
import { ThreadStore } from "./thread-store.ts";

// Invented repositories and threads only: no real pull request, account or database.
const tempDir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-pr-decisions-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

const entries = Object.entries(migrations);
const before = Object.fromEntries(
  entries.slice(
    0,
    entries.findIndex(([key]) => /^\d+_pr_merge_decisions$/.test(key)),
  ),
);

const open = (file: string, record: Parameters<typeof migratorOptions>[0]) =>
  SqliteMigrator.layer(migratorOptions(record)).pipe(
    Layer.provideMerge(SqliteClient.layer({ filename: file })),
  );

const threadOf = (id: string, more: Record<string, unknown> = {}) =>
  Schema.decodeUnknownSync(Thread)({
    id,
    projectId: "decisions-project",
    title: id,
    userNamed: false,
    model: { agent: "claude", model: "synthetic" },
    mode: "default",
    checkout: { kind: "main", path: "/invented/decisions" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: 1,
    ...more,
  });

const bound = (repo: string, number: number | string) => ({ repo, number, monitor: false });

/** Every decision row, its repository lowercased so the comparison doesn't hang on case. */
const rows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    repo: string;
    number: number;
    kind: string;
  }>`SELECT lower(repo) AS repo, number, kind FROM pr_merge_decisions ORDER BY number`;
});

const marks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    key: string;
    at: number;
    detail: string | null;
  }>`SELECT key, at, detail FROM pr_merge_decision_marks ORDER BY key`;
});

const raw = (data: unknown) => (typeof data === "string" ? data : JSON.stringify(data));

/** Writes a store as the release before the table left it: live, parked and closed threads, a fence and a freeze. */
const seed = (broken: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO projects (id, root, name)
      VALUES ('decisions-project', '/invented/decisions', 'decisions')`;
    const thread = (id: string, data: unknown, parked = false) =>
      sql`INSERT INTO threads (id, project_id, created_at, last_activity_at, parked, data)
        VALUES (${id}, 'decisions-project', 1, 1, ${parked ? 1 : 0}, ${raw(data)})`;
    yield* thread(
      "live",
      threadOf("live", { boundPr: bound("acme/app", 1), extraPrs: [bound("Acme/App", 2)] }),
    );
    yield* thread(
      "parked",
      threadOf("parked", { parked: true, boundPr: bound("ACME/app", 3) }),
      true,
    );
    yield* thread("duplicate", threadOf("duplicate", { boundPr: bound("acme/APP", 1) }));
    yield* thread("unbound", threadOf("unbound"));
    yield* sql`INSERT INTO closed_threads (thread_id, closed_at, data)
      VALUES ('closed', 1, ${raw(threadOf("closed", { boundPr: bound("acme/app", 4) }))})`;
    yield* sql`INSERT INTO merge_fences (key, data) VALUES ('acme/app#main', ${raw({
      key: "acme/app#main",
      moved: [],
      pending: { pr: { repo: "acme/app", number: 5 }, threadId: "live", head: "h", at: 1 },
    })})`;
    yield* sql`INSERT INTO merge_freezes (key, data) VALUES ('acme/app#main', ${raw({
      repo: "acme/app",
      branch: "main",
      disarmed: [{ number: 6 }],
    })})`;
    if (!broken) return;
    yield* thread("malformed", "{not json");
    yield* thread("spaced", { ...threadOf("spaced"), boundPr: bound("acme app", 7) });
    yield* thread("textual", { ...threadOf("textual"), boundPr: bound("acme/app", "8") });
    yield* thread("scalar", { ...threadOf("scalar"), boundPr: "acme/app#9" });
    yield* thread("loose", { ...threadOf("loose"), extraPrs: [10, bound("acme/app", 11)] });
    yield* sql`INSERT INTO closed_threads (thread_id, closed_at, data)
      VALUES ('closed-malformed', 1, '{not json')`;
    yield* sql`INSERT INTO merge_fences (key, data) VALUES ('acme/lib#main', '{not json')`;
    yield* sql`INSERT INTO merge_freezes (key, data) VALUES ('acme/lib#main', ${raw({
      repo: "acme/lib",
      branch: "main",
      disarmed: "everything",
    })})`;
  });

const preexisting = (numbers: ReadonlyArray<number>) =>
  numbers.map((number) => ({ repo: "acme/app", number, kind: "preexisting" }));

describe("migration 0025: one merge decision per pull request", () => {
  it.effect(
    "records every pull request a live, parked or closed thread, fence or freeze held",
    () =>
      Effect.gen(function* () {
        const file = join(yield* tempDir, "clean.db");
        const startedAt = Date.now();
        yield* seed(false).pipe(Effect.provide(open(file, before)));
        for (let reopen = 0; reopen < 2; reopen++)
          yield* Effect.gen(function* () {
            expect(yield* rows).toEqual(preexisting([1, 2, 3, 4, 5, 6]));
            const kept = yield* marks;
            // Nothing unreadable, so no barrier; the cutoff is when the table was made.
            expect(kept.map((m) => m.key)).toEqual(["since"]);
            expect(kept[0]!.at).toBeGreaterThanOrEqual(startedAt - 1000);
            expect(kept[0]!.at).toBeLessThanOrEqual(Date.now() + 1000);
          }).pipe(Effect.provide(open(file, migrations)));
      }).pipe(Effect.scoped),
  );

  it.effect("keeps what it can read and leaves a barrier naming every place it couldn't", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "broken.db");
      yield* seed(true).pipe(Effect.provide(open(file, before)));
      yield* Effect.gen(function* () {
        // The loose thread's readable extra is still recorded; nothing is guessed for the rest.
        expect(yield* rows).toEqual(preexisting([1, 2, 3, 4, 5, 6, 11]));
        const barrier = (yield* marks).find((m) => m.key === "uncertain");
        expect((JSON.parse(barrier!.detail!) as Array<string>).toSorted()).toEqual([
          "closed:closed-malformed",
          "fence:acme/lib#main",
          "freeze:acme/lib#main",
          "thread:loose",
          "thread:malformed",
          "thread:scalar",
          "thread:spaced",
          "thread:textual",
        ]);
      }).pipe(Effect.provide(open(file, migrations)));
    }).pipe(Effect.scoped),
  );

  it.effect("upgrades an empty store to no rows and no barrier", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "empty.db");
      yield* Effect.void.pipe(Effect.provide(open(file, before)));
      yield* Effect.gen(function* () {
        expect(yield* rows).toEqual([]);
        expect((yield* marks).map((m) => m.key)).toEqual(["since"]);
      }).pipe(Effect.provide(open(file, migrations)));
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a backfilled row through an unbind, a close and a reopen of the store", () =>
    Effect.gen(function* () {
      const file = join(yield* tempDir, "kept.db");
      yield* seed(false).pipe(Effect.provide(open(file, before)));
      for (let reopen = 0; reopen < 2; reopen++)
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          if (reopen === 0) {
            yield* store.updateThread(
              "live" as ThreadId,
              ({ boundPr: _, extraPrs: __, ...t }) => t,
            );
            yield* store.closeThread("parked" as ThreadId, 2);
          }
          expect((yield* store.getThread("live" as ThreadId)).boundPr).toBeUndefined();
          expect(yield* store.prMergeDecision({ repo: "ACME/APP", number: 1 })).toMatchObject({
            kind: "preexisting",
          });
          expect(yield* store.prMergeDecision({ repo: "acme/app", number: 3 })).toMatchObject({
            kind: "preexisting",
          });
          expect(yield* rows).toEqual(preexisting([1, 2, 3, 4, 5, 6]));
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
    }).pipe(Effect.scoped),
  );
});

describe("recording a merge decision", () => {
  const pr = { repo: "acme/app", number: 12 };

  it.effect("a later decision replaces the last; a weak one never replaces a decision", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const decide = (kind: "armed" | "stopped" | "preexisting" | "uncertain", actor: string) =>
        store.recordPrMergeDecision({ ...pr, kind, actor });
      yield* decide("uncertain", "runtime");
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "uncertain" });
      yield* decide("armed", "worker");
      yield* decide("preexisting", "migration");
      yield* decide("uncertain", "runtime");
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "armed", actor: "worker" });
      yield* store.recordPrMergeDecision({
        repo: "ACME/App",
        number: 12,
        kind: "stopped",
        actor: "user",
      });
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        repo: "acme/app",
        kind: "stopped",
        actor: "user",
      });
      expect(yield* store.prMergeDecision({ ...pr, number: 13 })).toBeUndefined();
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  it.effect("with a thread write commits both, or neither when the edit is refused", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO projects (id, root, name)
        VALUES ('decisions-project', '/invented/decisions', 'decisions')`;
      const thread = threadOf("writer");
      yield* store.insertThread(thread);
      const stored = yield* store.getThread(thread.id);
      // A refusal: the edit leaves the thread and names no decision.
      yield* store.updateThread(
        thread.id,
        (t) => t,
        undefined,
        undefined,
        () => undefined,
      );
      expect(yield* store.prMergeDecision(pr)).toBeUndefined();
      // A stop on a pull request the thread never bound: the thread is unchanged, the row is new.
      yield* store.updateThread(
        thread.id,
        (t) => t,
        undefined,
        undefined,
        () => ({
          ...pr,
          kind: "stopped",
          actor: thread.id,
          owner: thread.id,
        }),
      );
      expect(yield* store.prMergeDecision(pr)).toMatchObject({
        kind: "stopped",
        actor: thread.id,
        owner: thread.id,
      });
      const after = yield* store.getThread(thread.id);
      expect(after.boundPr).toEqual(stored.boundPr);
      expect(after.extraPrs).toEqual(stored.extraPrs);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );
});
