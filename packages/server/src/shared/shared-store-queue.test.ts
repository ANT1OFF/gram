import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { HostId, WorkspaceId } from "@gram/contracts";
import { SHARED_ABSENT } from "@gram/contracts/server";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { migrations, migratorOptions } from "../persistence/migrations.ts";
import { SqlClient } from "../platform/unstable.ts";
import { makeSharedStore, SHARED_STORE_QUEUE } from "./shared-store.ts";
import { sharedLog } from "../persistence/shared-log-rows.ts";
import { sharedTree } from "./tree.ts";

const REMOTE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");
const database = SqliteMigrator.layer(migratorOptions(migrations)).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
);

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
for (const scenario of ["first copy", "A B A C", "A B C D"] as const)
  it(`keeps history accurate with a stalled store: ${scenario}`, async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "gram-queue-"))),
          (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
        );
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO workspaces (id, created_at, data) VALUES (${WS}, 1, '{}')`;
        const failures: string[] = [];
        const store = yield* makeSharedStore(join(dir, "data"), {
          log: sharedLog(sql),
          threads: Effect.succeed([]),
          every: "1 hour",
          trouble: (_, kind, holds) =>
            Effect.sync(() => {
              if (holds) failures.push(kind);
            }),
        });
        const tree = sharedTree(join(dir, "source"), undefined, {
          claimReplaced: (held, size) => store.claimReplaced(WS, held, size),
        });
        const root = yield* tree.open;
        const names =
          scenario === "first copy"
            ? Array.from({ length: SHARED_STORE_QUEUE + 1 }, (_, i) => i + ".md")
            : ["f.md"];
        yield* Effect.forEach(
          names,
          (path) => Effect.promise(() => writeFile(join(root, path), "A")),
          { concurrency: 16, discard: true },
        );
        yield* store.watch(WS, tree);
        const ready = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const stalled = yield* store
          .act(WS, ({ latest }) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(ready, undefined);
              yield* Deferred.await(resume);
              return [...latest.values()].filter((version) => version.kept).length;
            }),
          )
          .pipe(Effect.forkScoped);
        yield* Deferred.await(ready);
        let copies = 0;
        const machine = {
          ...tree,
          write: () =>
            Effect.sync(() => {
              copies += 1;
              return { placed: true };
            }),
        };
        const steps =
          scenario === "first copy"
            ? names.map((path) => ({ path, text: "A", before: undefined, upload: false }))
            : scenario
                .split(" ")
                .slice(1)
                .map((text, index) => ({
                  path: "f.md",
                  text,
                  before: scenario.split(" ")[index],
                  upload: index === 0 || scenario === "A B C D",
                }));
        const roundSize = scenario === "first copy" ? 200 : 1;
        for (let i = 0; i < steps.length; i += roundSize) {
          const round = yield* store.forRound(REMOTE, WS, tree, machine, {
            counting: false,
            enough: () => false,
          });
          for (const { path, text, before, upload } of steps.slice(i, i + roundSize)) {
            if (!upload && before !== undefined)
              yield* Effect.promise(() => writeFile(join(root, path), text));
            const target = upload ? round.server : round.host;
            expect(
              (yield* target.write({
                path,
                offset: 0,
                size: 1,
                sha256: hash(text),
                mtimeMs: 1800000000000 + copies,
                data: Buffer.from(text).toString("base64"),
                ifMatch: before === undefined ? SHARED_ABSENT : hash(before),
              })).placed,
            ).toBe(true);
          }
          yield* round.ended;
        }
        yield* Deferred.succeed(resume, undefined);
        expect(yield* Fiber.join(stalled)).toBe(names.length);
        yield* Effect.yieldNow;
        if (scenario === "first copy") {
          expect(copies).toBe(names.length);
          expect(failures).toEqual([]);
          return;
        }
        yield* store.act(WS, () => Effect.void);
        const rows = yield* sharedLog(sql).history(WS, "f.md");
        expect(rows.map((row) => row.sha256)).toEqual(scenario.split(" ").map(hash));
        if (scenario === "A B C D") {
          expect(rows.map((row) => row.kept)).toEqual([true, true, true, true]);
          expect(failures).toEqual([]);
        }
      }).pipe(Effect.scoped, Effect.provide(database)),
    );
  }, 20_000);
