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
import { sharedTree } from "./tree.ts";

const REMOTE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");
const database = SqliteMigrator.layer(migratorOptions(migrations)).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
);

it("copies kept files to an empty machine without filling a stalled history queue", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const dir = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "gram-queue-"))),
        (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
      );
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO workspaces (id, created_at, data) VALUES (${WS}, 1, '{}')`;
      const tree = sharedTree(join(dir, "source"));
      const root = yield* tree.open;
      const names = Array.from({ length: SHARED_STORE_QUEUE + 1 }, (_, i) => i + ".md");
      yield* Effect.forEach(
        names,
        (path) => Effect.promise(() => writeFile(join(root, path), "x")),
        { concurrency: 16, discard: true },
      );
      const failures: string[] = [];
      const store = yield* makeSharedStore(join(dir, "data"), {
        sql,
        threads: Effect.succeed([]),
        every: "1 hour",
        trouble: (_, kind, holds) =>
          Effect.sync(() => {
            if (holds) failures.push(kind);
          }),
      });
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
      for (let offset = 0; offset < names.length; offset += 200) {
        const round = yield* store.forRound(REMOTE, WS, tree, machine, {
          counting: false,
          enough: () => false,
        });
        for (const path of names.slice(offset, offset + 200)) {
          yield* round.host.write({
            path,
            offset: 0,
            size: 1,
            sha256: createHash("sha256").update("x").digest("hex"),
            mtimeMs: 1,
            data: "eA==",
            ifMatch: SHARED_ABSENT,
          });
        }
        yield* round.ended;
      }
      yield* Deferred.succeed(resume, undefined);
      expect(yield* Fiber.join(stalled)).toBe(names.length);
      yield* Effect.yieldNow;
      expect(copies).toBe(names.length);
      expect(failures).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(database)),
  );
}, 20_000);
