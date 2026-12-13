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
import { intentDecision } from "../app-tools/merge-decisions.ts";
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
      disarmed: [{ number: 6, method: "squash" }],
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
    // A string beside good elements: the migration must still start, and keep the good ones.
    yield* thread(
      "stringy",
      threadOf("stringy", { parked: true, extraPrs: [bound("acme/app", 16)] }),
      true,
    ).pipe(
      Effect.andThen(sql`UPDATE threads SET data = json_insert(data, '$.extraPrs[#]', 'broken')
      WHERE id = 'stringy'`),
    );
    yield* sql`INSERT INTO closed_threads (thread_id, closed_at, data)
      VALUES ('closed-stringy', 1, ${raw({ ...threadOf("closed-stringy"), extraPrs: ["broken", bound("acme/app", 20)] })})`;
    yield* sql`INSERT INTO merge_freezes (key, data) VALUES ('acme/app#release', ${raw({
      repo: "acme/app",
      branch: "release",
      disarmed: ["broken", { number: 17, method: "squash" }],
    })})`;
    // Valid JSON in the wrong shape: an array for a thread, a binding missing a required field, a
    // boolean for a number, a carriage return in a name, a fence and a freeze missing their keys.
    yield* thread("listed", []);
    const { id: _, ...nameless } = threadOf("nameless", { boundPr: bound("acme/app", 22) });
    yield* thread("nameless", nameless);
    yield* thread("keyed", { ...threadOf("keyed"), extraPrs: { first: bound("acme/app", 23) } });
    yield* thread("unmonitored", {
      ...threadOf("unmonitored"),
      boundPr: { repo: "acme/app", number: 18 },
    });
    yield* thread("boolean", {
      ...threadOf("boolean"),
      boundPr: bound("acme/flag", true as never),
    });
    yield* thread("returned", { ...threadOf("returned"), boundPr: bound("acme/app\r", 21) });
    yield* sql`INSERT INTO merge_fences (key, data) VALUES ('acme/app#next', ${raw({
      pending: { pr: { repo: "acme/app", number: 19 }, threadId: "live", head: "h", at: 1 },
    })})`;
    yield* sql`INSERT INTO merge_freezes (key, data) VALUES ('acme/app#dev', ${raw({ repo: "acme/app" })})`;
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
        expect(yield* rows).toEqual(preexisting([1, 2, 3, 4, 5, 6, 11, 16, 17, 18, 19, 20, 22]));
        const barrier = (yield* marks).find((m) => m.key === "uncertain");
        expect((JSON.parse(barrier!.detail!) as Array<string>).toSorted()).toEqual([
          "closed:closed-malformed",
          "closed:closed-stringy",
          "fence:acme/app#next",
          "fence:acme/lib#main",
          "freeze:acme/app#dev",
          "freeze:acme/app#release",
          "freeze:acme/lib#main",
          "thread:boolean",
          "thread:keyed",
          "thread:listed",
          "thread:loose",
          "thread:malformed",
          "thread:nameless",
          "thread:returned",
          "thread:scalar",
          "thread:spaced",
          "thread:stringy",
          "thread:textual",
          "thread:unmonitored",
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

  const writer = Effect.gen(function* () {
    const store = yield* ThreadStore;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO projects (id, root, name)
      VALUES ('decisions-project', '/invented/decisions', 'decisions')`;
    const thread = threadOf("writer");
    yield* store.insertThread(thread);
    return { store, sql, thread, stored: yield* store.getThread(thread.id) };
  });

  it.effect("with a thread write commits both, or neither when the edit is refused", () =>
    Effect.gen(function* () {
      const { store, thread, stored } = yield* writer;
      // A refusal: the edit leaves the thread and names no decision.
      yield* store.updateThreadDeciding(
        thread.id,
        (t) => t,
        () => undefined,
      );
      expect(yield* store.prMergeDecision(pr)).toBeUndefined();
      // A stop on a pull request the thread never bound: the row is new, and names no owner.
      yield* store.updateThreadDeciding(
        thread.id,
        (t) => t,
        () => ({ ...pr, kind: "stopped", actor: thread.id }),
      );
      const row = yield* store.prMergeDecision(pr);
      expect(row).toMatchObject({ kind: "stopped", actor: thread.id });
      expect(row?.owner).toBeUndefined();
      const after = yield* store.getThread(thread.id);
      expect(after.boundPr).toEqual(stored.boundPr);
      expect(after.extraPrs).toEqual(stored.extraPrs);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );

  for (const failing of ["decision", "thread"] as const)
    it.effect(`a failing ${failing} write keeps neither, as a typed error`, () =>
      Effect.gen(function* () {
        const { store, sql, thread } = yield* writer;
        yield* failing === "decision"
          ? sql`CREATE TRIGGER refuse BEFORE INSERT ON pr_merge_decisions
              BEGIN SELECT RAISE(ABORT, 'invented failure'); END`
          : sql`CREATE TRIGGER refuse BEFORE UPDATE ON threads
              BEGIN SELECT RAISE(ABORT, 'invented failure'); END`;
        const error = yield* store
          .updateThreadDeciding(
            thread.id,
            (t) => ({ ...t, title: "renamed" }),
            () => ({ ...pr, kind: "armed", actor: thread.id }),
          )
          .pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "MergeDecisionUnrecorded" });
        expect(error.message).toContain("invented failure");
        const recorded = yield* store
          .recordPrMergeDecision({ ...pr, number: 13, kind: "stopped", actor: thread.id })
          .pipe(Effect.flip, Effect.option);
        yield* sql`DROP TRIGGER refuse`;
        expect(yield* store.prMergeDecision(pr)).toBeUndefined();
        expect((yield* store.getThread(thread.id)).title).toBe("writer");
        // A decision-only write fails typed too, and keeps nothing.
        expect(recorded._tag === "Some").toBe(failing === "decision");
        expect((yield* store.prMergeDecision({ ...pr, number: 13 })) === undefined).toBe(
          failing === "decision",
        );
      }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
    );

  it.effect("an arm the store's guards undo keeps the earlier stop", () =>
    Effect.gen(function* () {
      const { store, thread } = yield* writer;
      yield* store.recordPrMergeDecision({ ...pr, kind: "stopped", actor: "earlier" });
      // Another thread's merge of #12 is reserved and outlived its claim: a new binding gives way.
      yield* store.putMergeFence({
        key: "acme/app#main",
        moved: [],
        pending: { pr, threadId: "launcher" as ThreadId, head: "h", at: 1 },
      });
      const written = yield* store.updateThreadDeciding(
        thread.id,
        (t) => ({
          ...t,
          boundPr: {
            ...pr,
            monitor: false,
            mergeWhenReady: { method: "squash", allowedBy: "user", setAt: 5 },
          },
        }),
        (next) => intentDecision(next, pr, true, thread.id, 5),
      );
      expect(written.boundPr).toBeUndefined();
      expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "stopped", actor: "earlier" });
    }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
  );
});
