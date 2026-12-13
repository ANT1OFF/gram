import { ThreadId } from "@gram/contracts";
import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { spawn } from "node:child_process";
import { once } from "node:events";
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
    "question, plan, unrelated approvals and disables leave defaults alone and named merge cards block only their own PR",
    () =>
      Effect.gen(function* () {
        const file = join(yield* temp, "cards.db");
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO projects(id,root,name) VALUES('p','/invented','project')`;
          yield* sql`INSERT INTO threads(id,project_id,created_at,last_activity_at,data) VALUES('owner','p',1,1,'{}')`;
          const approval = (toolName: string, input: object) => ({
            kind: "approval",
            toolName,
            input,
            displayName: "Call",
            suggestions: [],
          });
          const cards = [
            { kind: "question", questions: [] },
            { kind: "plan", plan: "Plan" },
            approval("pr.close", pr),
            approval("mcp__gram__merge_when_ready", { enabled: false }),
            approval("set_auto_merge", { enabled: false, ...pr }),
            approval("mcp__gram__merge_when_ready", { pr: "acme/app#21" }),
            approval("merge_when_ready", { pr: "https://github.com/acme/app/pull/22" }),
            approval("mcp__gram__set_auto_merge", { repo: "acme/app", number: 23 }),
            approval("pr.merge", { repo: "acme/app", number: 24 }),
          ];
          for (const [index, card] of cards.entries()) {
            const id = String(index);
            yield* sql`INSERT INTO requests(thread_id,id,created_at,request) VALUES ('owner',${id},1,${JSON.stringify({ ...card, id })})`;
          }
        }).pipe(
          Effect.provide(
            SqliteMigrator.layer(migratorOptions(previous)).pipe(
              Layer.provideMerge(SqliteClient.layer({ filename: file })),
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const store = yield* ThreadStore;
          yield* store.clearRequests();
          expect(yield* armDefaultDecision(sql, { ...pr, number: 99 }, owner, 2)).toEqual(
            expect.any(String),
          );
          expect(yield* store.prMergeDecision(pr)).toBeUndefined();
          for (const number of [21, 22, 23, 24]) {
            expect(yield* store.prMergeDecision({ ...pr, number })).toMatchObject({
              kind: "uncertain",
            });
            expect(yield* armDefaultDecision(sql, { ...pr, number }, owner, 2)).toBeUndefined();
          }
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      }).pipe(Effect.scoped),
  );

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
    "boot reaps dead exchanges but retains their veto and another process's live exchange and card",
    () =>
      Effect.gen(function* () {
        const file = join(yield* temp, "restart.db");
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO projects(id,root,name) VALUES('p','/invented','project')`;
          yield* sql`INSERT INTO threads(id,project_id,created_at,last_activity_at,thread_json) VALUES('owner','p',1,1,'{}')`;
          yield* store.reserveMergeRequest("exchange:12", owner, { pr, decliner: "host" });
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
        const script = `
          import * as Effect from "effect/Effect";
          import {ThreadStore} from "${new URL("./thread-store.ts", import.meta.url).href}";
          await Effect.runPromise(Effect.gen(function*(){
            const store=yield* ThreadStore;
            const pr={repo:"acme/app",number:13};
            yield* store.reserveMergeRequest("exchange:13","owner",{pr,decliner:"host"});
            yield* store.reserveMergeRequest("card","owner",{pr,decliner:"user"});
            yield* store.putRequest("owner",{id:"card",kind:"approval",toolName:"merge_when_ready",displayName:"Merge",input:{},suggestions:[]},1);
            yield* Effect.promise(()=>new Promise(()=>{
              process.stdin.resume();
              process.stdin.once("end",()=>process.exit(0));
              process.stdout.write("ready");
            }));
          }).pipe(Effect.provide(ThreadStore.layerSqlite(process.argv[1]))));
        `;
        yield* Effect.gen(function* () {
          const child = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const worker = spawn(process.execPath, ["--input-type=module", "-e", script, file], {
                env: {},
                stdio: ["pipe", "pipe", "inherit"],
              });
              return { worker, exited: once(worker, "exit") };
            }),
            ({ worker, exited }) =>
              Effect.promise(async () => {
                worker.stdin.end();
                await exited;
              }),
          );
          expect(
            yield* Effect.promise(() =>
              Promise.race([
                once(child.worker.stdout, "data").then(([data]) => String(data)),
                child.exited.then(() => "exited"),
              ]),
            ),
          ).toBe("ready");
          yield* Effect.gen(function* () {
            const store = yield* ThreadStore;
            const sql = yield* SqlClient.SqlClient;
            yield* store.clearRequests();
            expect(
              yield* sql`SELECT number,request_id FROM pr_merge_requests ORDER BY request_id`,
            ).toEqual([
              { number: 13, request_id: "card" },
              { number: 13, request_id: "exchange:13" },
            ]);
            expect(yield* store.listRequests(owner)).toMatchObject([{ id: "card" }]);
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
        }).pipe(Effect.scoped);
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const sql = yield* SqlClient.SqlClient;
          yield* store.clearRequests();
          expect(yield* store.listRequests(owner)).toEqual([]);
          expect(yield* sql`SELECT number FROM pr_merge_requests`).toEqual([]);
          expect(yield* store.prMergeDecision({ ...pr, number: 13 })).toMatchObject({
            kind: "uncertain",
            actor: "interrupted",
          });
        }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      }).pipe(Effect.scoped),
  );
});
