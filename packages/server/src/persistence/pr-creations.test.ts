import { cloneIdentityOf } from "../host/repos.ts";
import { HostId, Thread, ThreadId } from "@gram/contracts";
import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlClient } from "../platform/unstable.ts";
import { migrations, migratorOptions } from "./migrations.ts";
import { creationScope, insertCreation } from "./pr-creations.ts";
import { ThreadStore } from "./thread-store.ts";

const worker = Schema.decodeUnknownSync(Thread)({
  id: "worker",
  projectId: "p",
  title: "feature",
  userNamed: false,
  model: { agent: "claude", model: "synthetic" },
  mode: "default",
  checkout: {
    kind: "worktree",
    path: "/invented/work",
    branch: "feat/work",
    branchMade: true,
    cloneIdentity: cloneIdentityOf("https://github.com/acme/app.git"),
  },
  labels: [],
  pinned: false,
  parked: false,
  unread: false,
  createdAt: 1,
  lastActivityAt: 1,
  spawnedBy: { threadId: "boss", feature: "work" },
  workspaceId: "workspace",
  boundPr: { repo: "acme/app", number: 12, monitor: true },
});
const previous = Object.fromEntries(
  Object.entries(migrations).filter(([key]) => Number(key.slice(0, 4)) <= 27),
);

it.effect("upgrades 0027 without inferring creation from a worker binding or changing stops", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-creation-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    );
    const filename = join(dir, "store.db");
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO projects(id,root,name) VALUES('p','/invented','project')`;
      yield* sql`INSERT INTO threads(id,project_id,created_at,last_activity_at,thread_json) VALUES('worker','p',1,1,${JSON.stringify(worker)})`;
      yield* sql`INSERT INTO pr_merge_decisions(repo,number,kind,at) VALUES ('acme/app',13,'stopped',1)`;
    }).pipe(
      Effect.provide(
        SqliteMigrator.layer(migratorOptions(previous)).pipe(
          Layer.provideMerge(SqliteClient.layer({ filename })),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ThreadStore;
      expect((yield* store.getThread(worker.id)).boundPr).toEqual(worker.boundPr);
      expect(yield* store.prMergeDecision({ repo: "acme/app", number: 13 })).toMatchObject({
        kind: "stopped",
      });
      expect(yield* sql`SELECT * FROM pr_creations`).toEqual([]);
    }).pipe(Effect.provide(ThreadStore.layerSqlite(filename)));
  }).pipe(Effect.scoped),
);

it.effect("a second worker cannot replace the original creator by changing repository case", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const scope = creationScope(worker);
    if (!scope) return yield* Effect.die("missing worker scope");
    const pr = { repo: "acme/app", number: 14, url: "https://github.com/acme/app/pull/14" };
    yield* insertCreation(sql, scope, pr, 2);
    yield* insertCreation(
      sql,
      { ...scope, worker: ThreadId.make("other") },
      { ...pr, repo: "ACME/APP" },
      3,
    );
    expect(yield* sql`SELECT worker,started_at FROM pr_creations`).toEqual([
      { worker: worker.id, started_at: 2 },
    ]);
  }).pipe(Effect.provide(ThreadStore.layerSqlite(":memory:"))),
);

it("excludes standalone threads, main checkouts and checkout overrides", () => {
  const { spawnedBy, ...standalone } = worker;
  expect(spawnedBy).toBeDefined();
  const { branchMade, ...existing } = worker.checkout;
  const { cloneIdentity, ...unknown } = worker.checkout;
  expect(branchMade).toBe(true);
  expect(cloneIdentity).toBeDefined();
  expect(creationScope({ ...worker, checkout: existing })).toBeUndefined();
  expect(creationScope({ ...worker, checkout: unknown })).toBeUndefined();
  expect(
    creationScope({ ...worker, checkout: { ...worker.checkout, untrusted: true } }),
  ).toBeUndefined();
  expect(creationScope(standalone)).toBeUndefined();
  expect(
    creationScope({ ...worker, checkout: { ...worker.checkout, kind: "main" } }),
  ).toBeUndefined();
  expect(
    creationScope({ ...worker, checkout: { ...worker.checkout, hostId: HostId.make("remote") } }),
  ).toBeUndefined();
  expect(creationScope({ ...worker, role: "dream" })).toBeUndefined();
  const { workspaceId, ...noWorkspace } = worker;
  expect(workspaceId).toBeDefined();
  expect(creationScope(noWorkspace)).toBeUndefined();
  expect(
    creationScope({ ...worker, checkout: { kind: "main", path: "/invented" } }),
  ).toBeUndefined();
  expect(creationScope({ ...worker, currentCheckout: worker.checkout })).toBeUndefined();
});

it.effect("upgrading 0028 leaves even an exact prior creation ineligible", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO pr_creations VALUES('acme/app',12,'worker',1,'workspace','boss','p','/invented/work','feat/work',2,3)`;
    yield* Effect.gen(function* () {
      expect(yield* sql`SELECT worker,default_attempt FROM pr_creations`).toEqual([
        { worker: "worker", default_attempt: null },
      ]);
    }).pipe(Effect.provide(SqliteMigrator.layer(migratorOptions(migrations))));
  }).pipe(
    Effect.provide(
      SqliteMigrator.layer(
        migratorOptions(
          Object.fromEntries(
            Object.entries(migrations).filter(([key]) => Number(key.slice(0, 4)) <= 28),
          ),
        ),
      ).pipe(Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))),
    ),
  ),
);

it.effect("upgrading 0029 retires pending receipts with no continuous setting history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const data = JSON.stringify({ charter: { mergeDefault: "whenReady", autonomy: "full" } });
    yield* sql`INSERT INTO workspaces(id,created_at,data) VALUES('workspace',1,${data})`;
    yield* sql`INSERT INTO pr_creations VALUES('acme/app',12,'worker',1,'workspace','boss','p','/invented/work','feat/work',2,3,'pending')`;
    yield* Effect.gen(function* () {
      expect(yield* sql`SELECT default_attempt FROM pr_creations`).toEqual([
        { default_attempt: null },
      ]);
      expect(yield* sql`SELECT data,length(merge_period) AS size FROM workspaces`).toEqual([
        { data, size: 32 },
      ]);
    }).pipe(Effect.provide(SqliteMigrator.layer(migratorOptions(migrations))));
  }).pipe(
    Effect.provide(
      SqliteMigrator.layer(
        migratorOptions(
          Object.fromEntries(
            Object.entries(migrations).filter(([key]) => Number(key.slice(0, 4)) <= 29),
          ),
        ),
      ).pipe(Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))),
    ),
  ),
);

it.effect("upgrading 0030 repairs only confirmed withdrawals and preserves later vetoes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO pr_merge_decisions(repo,number,kind,actor,at) VALUES
      ('acme/app',12,'uncertain','settingOff',1),('acme/app',13,'uncertain','settingOff',1),
      ('acme/app',14,'stopped','user',1),('acme/app',15,'declined','user',1)`;
    yield* sql`INSERT INTO pr_merge_landed VALUES('ACME/app',12),('acme/app',14)`;
    yield* Effect.gen(function* () {
      yield* sql`INSERT INTO pr_merge_landed VALUES('acme/app',15)`;
      expect(yield* sql`SELECT number,kind FROM pr_merge_decisions ORDER BY number`).toEqual([
        { number: 12, kind: "merged" },
        { number: 13, kind: "uncertain" },
        { number: 14, kind: "stopped" },
        { number: 15, kind: "declined" },
      ]);
    }).pipe(Effect.provide(SqliteMigrator.layer(migratorOptions(migrations))));
  }).pipe(
    Effect.provide(
      SqliteMigrator.layer(
        migratorOptions(
          Object.fromEntries(
            Object.entries(migrations).filter(([key]) => Number(key.slice(0, 4)) <= 30),
          ),
        ),
      ).pipe(Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" }))),
    ),
  ),
);
