import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { HostId, WorkspaceId, ThreadId, type Thread } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { mkdtemp, rm, writeFile, readFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import type { WorkerHost } from "../host/worker-host.ts";
import { migrations, migratorOptions } from "../persistence/migrations.ts";
import { SqlClient } from "../platform/unstable.ts";
import { sharedOnHost } from "./host-shared.ts";
import { makeSharedFolders } from "./shared-folders.ts";
import { sharedLog } from "../persistence/shared-log-rows.ts";
import { SHARED_STORE_DIR } from "./shared-store.ts";

const database = SqliteMigrator.layer(migratorOptions(migrations)).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
);
const ws = WorkspaceId.make("ws");
const id = HostId.make("machine");
const thread = {
  id: ThreadId.make("thread"),
  workspaceId: ws,
  checkout: { kind: "worktree", path: "/work", hostId: id },
} as unknown as Thread;

for (const kind of ["waiting notice", "queued changes", "running conflict", "new files"] as const)
  it(`handles ${kind} at a stop when the subscriber closes first`, async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const dir = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "gram-stop-"))),
          (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
        );
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO workspaces (id,created_at,data) VALUES (${ws},1,'{}')`;
        const host = join(dir, "host");
        const data = join(dir, "data");
        const shared = sharedOnHost(host);
        const start = (first: boolean) =>
          Effect.gen(function* () {
            const running = yield* Deferred.make<void>();
            const folders = yield* makeSharedFolders(
              data,
              { get: () => Effect.succeed({ id, shared } as unknown as WorkerHost) },
              "1 hour",
              undefined,
              undefined,
              {
                log: sharedLog(sql),
                threads:
                  first && kind !== "waiting notice"
                    ? Deferred.succeed(running, undefined).pipe(Effect.andThen(Effect.never))
                    : Effect.succeed([thread]),
              },
            );
            const notices: string[] = [];
            yield* folders.notices.pipe(
              Stream.runForEach((n) =>
                Effect.sync(() => {
                  if (n.kind === "store") notices.push(n.text);
                }),
              ),
              Effect.forkScoped,
            );
            yield* Effect.yieldNow;
            if (first) {
              yield* folders.forSession(thread);
              if (kind === "running conflict" || kind === "new files") {
                const local = join(data, "shared", ws, "report.md");
                const remote = join(host, ws, "report.md");
                yield* Effect.promise(async () => {
                  await writeFile(remote, "remote payload");
                  if (kind === "running conflict") {
                    await utimes(remote, 1800000000, 1800000000);
                    await writeFile(local, "local payload");
                    await utimes(local, 1800000100, 1800000100);
                  } else await writeFile(join(host, ws, "second.md"), "another payload");
                });
                const places = yield* folders.placesOf(thread);
                yield* places!.inStep;
                yield* Deferred.await(running);
                if (kind === "running conflict")
                  expect(yield* Effect.promise(() => readFile(remote, "utf8"))).toBe(
                    "local payload",
                  );
                else
                  expect(
                    yield* Effect.promise(() =>
                      readFile(join(data, "shared", ws, "second.md"), "utf8"),
                    ),
                  ).toBe("another payload");
                return notices;
              }
              if (kind === "waiting notice")
                yield* Effect.promise(async () => {
                  await rm(join(data, SHARED_STORE_DIR), { recursive: true, force: true });
                  await writeFile(join(data, SHARED_STORE_DIR), "blocked");
                });
              for (const contents of kind === "waiting notice"
                ? ["first payload"]
                : ["first payload", "second payload", "third payload"]) {
                yield* Effect.promise(() => writeFile(join(host, ws, "report.md"), contents));
                const places = yield* folders.placesOf(thread);
                yield* places!.inStep;
                expect(
                  yield* Effect.promise(() =>
                    readFile(join(data, "shared", ws, "report.md"), "utf8"),
                  ),
                ).toBe(contents);
              }
              if (kind === "waiting notice") {
                const history = sharedLog(sql).history(ws, "report.md");
                for (let n = 0; n < 30 && (yield* history).length === 0; n++)
                  yield* Effect.sleep("5 millis");
                expect((yield* history)[0]?.kept).toBe(false);
              }
            } else yield* Effect.sleep("650 millis");
            return notices;
          }).pipe(Effect.scoped);
        expect(yield* start(true)).toEqual([]);
        if (kind === "new files") {
          expect(yield* start(false)).toEqual([]);
          return;
        }
        const record = yield* Effect.promise(() =>
          readFile(join(data, "shared-sync", "told.json"), "utf8"),
        );
        expect(record).toContain("report.md");
        expect(record).not.toContain("payload");
        const replay = yield* start(false);
        expect(replay).toHaveLength(1);
        expect(replay[0]).toContain("report.md");
        expect(yield* start(false)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(database)),
    );
  });
