import { ThreadId } from "@gram/contracts";
import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqlClient } from "../platform/unstable.ts";
import { migrations, migratorOptions } from "./migrations.ts";
import { armDefaultDecision } from "./pr-merge-decisions.ts";
import { ThreadStore } from "./thread-store.ts";

const pr = { repo: "acme/app", number: 12 };
const owner = ThreadId.make("owner");
const temp = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-cutover-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);
const previous = Object.fromEntries(
  Object.entries(migrations).filter(([key]) => Number(key.slice(0, 4)) <= 26),
);

describe("merge writer cutover", () => {
  it.effect(
    "a writer already connected at 0026 cannot read a token as manual, rewrite it, show a card or reserve a launch",
    () =>
      Effect.gen(function* () {
        const file = join(yield* temp, "upgrade.db");
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO projects(id,root,name) VALUES('p','/invented','project')`;
          yield* sql`INSERT INTO threads(id,project_id,created_at,last_activity_at,data) VALUES('owner','p',1,1,'{}')`;
          const card = {
            kind: "approval",
            toolName: "merge_when_ready",
            displayName: "Merge",
            input: {},
            suggestions: [],
          };
          for (const id of ["known", "legacy"])
            yield* sql`INSERT INTO requests(thread_id,id,created_at,request) VALUES ('owner',${id},1,${JSON.stringify({ ...card, id })})`;
          yield* sql`INSERT INTO pr_merge_requests(thread_id,request_id,repo,number,at) VALUES
        ('owner','known','acme/app',12,1),('owner','exchange:cut','acme/app',13,1)`;
          yield* sql`INSERT INTO pr_merge_decisions(repo,number,kind,at) VALUES ('acme/app',13,'stopped',1)`;
        }).pipe(
          Effect.provide(
            SqliteMigrator.layer(migratorOptions(previous)).pipe(
              Layer.provideMerge(SqliteClient.layer({ filename: file })),
            ),
          ),
        );
        const old = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(file)),
          (db) => Effect.sync(() => db.close()),
        );
        const read = old.prepare("SELECT data FROM threads");
        expect(read.all()).toHaveLength(1);
        const edits = [
          "UPDATE threads SET data = '{}'",
          "INSERT INTO requests VALUES ('owner','more',2,'{}')",
          "INSERT INTO merge_fences(key,data) VALUES ('main','{}')",
          "UPDATE pr_merge_decisions SET authorization = NULL",
          "INSERT INTO pr_merge_requests(thread_id,request_id,repo,number,at) VALUES ('owner','late','acme/app',15,1)",
        ].map((statement) => old.prepare(statement));
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          expect(() => read.all()).toThrow(/no such column/);
          for (const edit of edits) expect(() => edit.run()).toThrow(/column|table/);
          expect(yield* store.listRequests(owner)).toHaveLength(2);
          yield* store.clearRequests();
          expect(yield* store.listRequests(owner)).toEqual([]);
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const store = yield* ThreadStore;
          expect(yield* sql`SELECT * FROM pr_merge_requests`).toEqual([]);
          expect(yield* store.prMergeDecision(pr)).toMatchObject({ kind: "uncertain" });
          expect(yield* store.prMergeDecision({ ...pr, number: 13 })).toMatchObject({
            kind: "stopped",
          });
          expect(yield* armDefaultDecision(sql, { ...pr, number: 14 }, owner, 2)).toBeUndefined();
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "boot reaps dead exchanges but retains their veto and another process's live exchange",
    () =>
      Effect.gen(function* () {
        const file = join(yield* temp, "restart.db");
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const sql = yield* SqlClient.SqlClient;
          for (const number of [12, 13])
            yield* store.reserveMergeRequest("exchange:" + number, owner, {
              pr: { ...pr, number },
              decliner: "host",
            });
          yield* sql`UPDATE pr_merge_requests SET process_id=2147483647 WHERE number=12`;
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const sql = yield* SqlClient.SqlClient;
          yield* store.clearRequests();
          expect(yield* sql`SELECT number FROM pr_merge_requests`).toEqual([{ number: 13 }]);
          expect(yield* store.prMergeDecision(pr)).toMatchObject({
            kind: "uncertain",
            actor: "interrupted",
          });
          expect(yield* store.claimRestoration(pr)).toBeDefined();
          expect(yield* armDefaultDecision(sql, pr, owner, 2)).toBeUndefined();
          expect(yield* armDefaultDecision(sql, { ...pr, number: 14 }, owner, 2)).toEqual(
            expect.any(String),
          );
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      }).pipe(Effect.scoped),
  );
});
