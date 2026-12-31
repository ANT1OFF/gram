import { SqliteMigrator } from "@effect/sql-sqlite-node";
import { HostId, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { durableSqliteLayer } from "../persistence/durable-commit.ts";
import { migrations, migratorOptions } from "../persistence/migrations.ts";
import { sharedLog } from "../persistence/shared-log-rows.ts";
import { sqliteRecords } from "../persistence/sqlite-records.ts";
import { seedWorldDatabase } from "../persistence/test-database.ts";
import { SqlClient } from "../platform/unstable.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { sharedCopyStoreAt } from "./copy-store.ts";
import { ServerConfig } from "../config.ts";
import { Embedding } from "../embedding/embedding.ts";
import { makeSharedCopy, SharedCopyLive } from "./shared-copy.ts";
import { sharedOnHost } from "./host-shared.ts";
import type { SharedNotice } from "./limit-notices.ts";
import { makeSharedFolders, SharedFolders, type SharedFoldersShape } from "./shared-folders.ts";
import type { SharedVersion } from "./shared-log.ts";
import { makeSharedOrigin } from "./shared-restore.ts";
import { isSha256, SHARED_STORE_DIR } from "./store-bodies.ts";

const TOKEN = "object-store-token-0123456789abcdef";
const WS = WorkspaceId.make("ws-1");
const MACHINE = Buffer.from("machine-1").toString("hex");
const NAME = "0f8fad5b-d9cb-469f-a165-70867728950e";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

interface Sent {
  readonly after: number;
  readonly setAside?: boolean;
  readonly versions?: ReadonlyArray<{ readonly seq: number }>;
  readonly kept?: ReadonlyArray<{ readonly sha256: string }>;
  readonly dropped?: ReadonlyArray<string>;
  readonly reads?: ReadonlyArray<{ readonly path: string; readonly at: number }>;
}

/** The deployment's side, kept in memory: the calls of docs/EMBEDDING.md, "The shared folder's copy". */
interface Copy {
  readonly url: string;
  readonly server: Server;
  readonly objects: Map<string, Buffer>;
  versions: Array<{ readonly seq: number }>;
  aside: number;
  readonly bodies: Set<string>;
  readonly reads: Map<string, number>;
  /** Each call as `METHOD path`, in order. */
  readonly calls: Array<string>;
  readonly refuses: Set<string>;
  /** Called as each call comes in. */
  heard: (call: string) => Promise<void>;
  /** Answers every call with this instead. */
  status: number | undefined;
}

const startCopy = () =>
  new Promise<Copy>((resolve) => {
    const answer = (method: string, url: URL, body: Buffer): readonly [number, unknown] => {
      const path = decodeURIComponent(url.pathname);
      if (copy.status !== undefined) return [copy.status, {}];
      if (path === "/objects") {
        const prefix = url.searchParams.get("prefix")!;
        if (method === "DELETE")
          for (const key of copy.objects.keys())
            if (key.startsWith(prefix)) copy.objects.delete(key);
        return [200, { keys: [...copy.objects.keys()].filter((key) => key.startsWith(prefix)) }];
      }
      if (path.startsWith("/objects/")) {
        const key = path.slice("/objects/".length);
        if (method === "PUT" && copy.refuses.has(key)) return [400, {}];
        if (method === "PUT") copy.objects.set(key, body);
        return method === "PUT"
          ? [200, {}]
          : copy.objects.has(key)
            ? [200, copy.objects.get(key)]
            : [404, {}];
      }
      const after = Number(url.searchParams.get("after"));
      if (path === `/shared/${WS}/versions`)
        return [200, { versions: copy.versions.filter(({ seq }) => seq > after).slice(0, 500) }];
      if (path === `/shared/${WS}/reads`)
        return [200, { reads: [...copy.reads].map(([read, at]) => ({ path: read, at })) }];
      const last = copy.versions.at(-1)?.seq ?? 0;
      if (method === "GET") return [200, { last, bodies: [...copy.bodies] }];
      const sent = JSON.parse(body.toString("utf8")) as Sent;
      if (sent.setAside === true) {
        copy.aside += copy.versions.filter(({ seq }) => seq > sent.after).length;
        copy.versions = copy.versions.filter(({ seq }) => seq <= sent.after);
      } else if (sent.after !== last) return [409, {}];
      copy.versions.push(...(sent.versions ?? []));
      for (const each of sent.kept ?? []) copy.bodies.add(each.sha256);
      for (const each of sent.dropped ?? []) copy.bodies.delete(each);
      for (const each of sent.reads ?? []) copy.reads.set(each.path, each.at);
      return [200, { last, kept: (sent.kept ?? []).map((each) => each.sha256) }];
    };
    const server = createServer((req, res) => {
      const chunks: Array<Buffer> = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      const respond = async () => {
        copy.calls.push(`${req.method} ${req.url}`);
        await copy.heard(`${req.method} ${req.url}`);
        const [status, body] = answer(
          req.method ?? "GET",
          new URL(req.url ?? "/", "http://store"),
          Buffer.concat(chunks),
        );
        res.writeHead(status).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
      };
      req.on("end", () => void respond());
    });
    const copy: Copy = {
      url: "",
      server,
      objects: new Map(),
      versions: [],
      aside: 0,
      bodies: new Set(),
      reads: new Map(),
      calls: [],
      refuses: new Set(),
      heard: () => Promise.resolve(),
      status: undefined,
    };
    server.listen(0, "127.0.0.1", () =>
      resolve(
        Object.assign(copy, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
      ),
    );
  });

let dir: string;
let copy: Copy;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-copy-"));
  copy = await startCopy();
});
afterEach(async () => {
  copy.server.closeAllConnections();
  await new Promise((resolve) => copy.server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

const put = async (path: string, text: string) => {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, text);
};

/** A server with a data folder and a database of its own, both named `disk`. */
const onDisk = <A>(
  disk: string,
  use: (server: ReturnType<typeof serverOn>) => Effect.Effect<A, unknown, Scope.Scope>,
) => {
  const filename = join(dir, `${disk}.db`);
  const run = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT OR IGNORE INTO workspaces (id, created_at, data) VALUES (${WS}, 1, '{}')`;
    return yield* use(serverOn(join(dir, disk), sql, yield* Effect.scope));
  }).pipe(
    Effect.scoped,
    Effect.provide(
      SqliteMigrator.layer(migratorOptions(migrations)).pipe(
        Layer.provideMerge(durableSqliteLayer({ filename })),
      ),
    ),
  );
  // Each disk gets a separate copy of the migrated schema. Reopens keep the original file.
  return Effect.runPromise(
    existsSync(filename) ? run : Effect.andThen(seedWorldDatabase(filename), run),
  );
};

const serverOn = (dataDir: string, sql: SqlClient.SqlClient, scope: Scope.Scope) => {
  const log = sharedLog(sql);
  const store = sharedCopyStoreAt({ url: copy.url, token: TOKEN });
  const startedLogs: Array<string> = [];
  const origin = makeSharedOrigin(dataDir, log, store, scope);
  const folder = join(dataDir, "shared", WS);
  const objects = join(dataDir, SHARED_STORE_DIR, WS, "objects");
  const append = (change: Partial<SharedVersion> & { readonly path: string }) =>
    log.append(WS, {
      sha256: undefined,
      size: 0,
      at: 1_000,
      hostId: undefined,
      threadId: undefined,
      conflict: false,
      refused: false,
      kept: false,
      ...change,
    });
  return {
    store,
    log,
    folder,
    objects,
    startedLogs,
    /** A file written in the folder, as the store then logs it. */
    write: (path: string, text: string, at = 1_000) =>
      Effect.promise(async () => {
        await put(join(folder, path), text);
        await put(join(objects, sha(text)), text);
      }).pipe(
        Effect.andThen(append({ path, sha256: sha(text), size: text.length, at, kept: true })),
      ),
    remove: (path: string, at = 1_000) =>
      Effect.promise(() => rm(join(folder, path))).pipe(
        Effect.andThen(append({ path, at, cause: "rm" })),
      ),
    append,
    agree: (files: Record<string, string>, server = NAME) =>
      Effect.promise(async () => {
        await put(join(folder, ".gram-mirror"), NAME);
        await put(
          join(dataDir, "shared-sync", MACHINE, `${WS}.json`),
          JSON.stringify({ files, server, host: "there" }),
        );
      }),
    copier: () =>
      makeSharedCopy(dataDir, log, store, {
        startLog: (id) => Effect.sync(() => startedLogs.push(id)),
        ready: origin.ready,
      }),
    restore: origin.ready(WS),
  };
};

const olderDisk = (server: ReturnType<typeof serverOn>) =>
  Effect.gen(function* () {
    yield* server.write("plan.md", "one", 1_000);
    yield* server.write("gone.md", "gone", 2_000);
    yield* server.write("mine.md", "m1", 3_000);
  });

const puts = () => copy.calls.filter((call) => call.startsWith("PUT")).length;

/** Drive only the waits under test. All requests still hit the loopback server. */
const withSleeps = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  sleep: (ms: number) => Effect.Effect<void> | undefined,
  elapsed = () => 0,
) =>
  Effect.gen(function* () {
    const live = yield* Clock.Clock;
    return yield* effect.pipe(
      Effect.provideService(Clock.Clock, {
        ...live,
        currentTimeMillis: Effect.map(live.currentTimeMillis, (now) => now + elapsed()),
        currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe() + elapsed(),
        currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
        monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
        sleep: (duration) => sleep(Duration.toMillis(duration)) ?? live.sleep(duration),
      }),
    );
  });

const withRetries = <A, E, R>(effect: Effect.Effect<A, E, R>, expected: readonly number[]) =>
  Effect.gen(function* () {
    const waits: number[] = [];
    const result = yield* withSleeps(effect, (ms) => {
      if (!expected.includes(ms)) return undefined;
      return Effect.sync(() => {
        waits.push(ms);
      });
    });
    expect(waits).toEqual(expected);
    return result;
  });

describe("the shared folder's copy", () => {
  it("sends bodies before the versions that name them, and nothing twice", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one");
        yield* server.write("plan.md", "two");
        yield* server.write("same.md", "two");
        yield* server.remove("same.md");
        const copier = server.copier();
        yield* copier.pass;
        expect(copy.versions.map(({ seq }) => seq)).toEqual([1, 2, 3, 4]);
        expect([...copy.bodies].toSorted()).toEqual([sha("one"), sha("two")].toSorted());
        expect(copy.objects.get(`shared/${WS}/${sha("two")}`)?.toString()).toBe("two");
        const lastPut = copy.calls.findLastIndex((call) => call.startsWith("PUT"));
        expect(copy.calls.indexOf(`POST /shared/${WS}`)).toBeGreaterThan(lastPut);

        const calls = copy.calls.length;
        yield* copier.pass;
        expect(copy.calls.length).toBe(calls);
        // Another start asks what the copy has, and sends nothing it has.
        yield* server.copier().pass;
        expect(puts()).toBe(2);
      }),
    ));

  it("lets go of a body the store dropped, and carries on after an outage", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        const copier = server.copier();
        yield* server.write("plan.md", "one");
        yield* copier.pass;
        yield* server.write("plan.md", "two");
        copy.status = 503;
        yield* copier.pass;
        copy.status = undefined;
        expect(copy.versions).toHaveLength(1);
        const calls = copy.calls.length;
        yield* copier.pass;
        expect(copy.calls.length).toBe(calls);
        yield* copier.lastPass;
        expect(copy.versions).toHaveLength(2);
        yield* server.log.dropped(WS, [sha("one")]);
        yield* copier.pass;
        expect([...copy.bodies]).toEqual([sha("two")]);
      }),
    ));

  it("asks a deployment that keeps no copy once, not at every pass", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        copy.status = 404;
        yield* server.write("plan.md", "one");
        const copier = server.copier();
        yield* copier.pass;
        yield* copier.pass;
        expect(copy.calls).toEqual([`GET /shared/${WS}`, `GET /shared/${WS}`]);
      }),
    ));

  it("starts the log of a folder an older release left without one", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => put(join(server.folder, "old.md"), "old"));
        yield* server.copier().pass;
        expect(server.startedLogs).toEqual([WS]);
      }),
    ));

  it("sends what a machine agreed on only once the log has all it names", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        const key = `shared-sync/${MACHINE}/${WS}.json`;
        yield* server.write("plan.md", "one");
        yield* server.agree({ "plan.md": sha("one"), "late.md": sha("late") });
        yield* server.copier().pass;
        expect(copy.objects.has(key)).toBe(false);
        yield* server.write("late.md", "late");
        yield* server.copier().pass;
        expect(copy.objects.has(key)).toBe(true);
        // One made with another copy of the folder says nothing of this one.
        copy.objects.delete(key);
        yield* server.agree({ "plan.md": sha("one") }, "another-copy");
        yield* server.copier().pass;
        expect(copy.objects.has(key)).toBe(false);
      }),
    ));

  it("brings the folder, its versions and its agreements back onto an empty disk", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one", 5_000);
        yield* server.write("plan.md", "two", 6_000);
        yield* server.write("deep/er/notes.md", "notes", 7_000);
        yield* server.write("gone.md", "gone", 8_000);
        yield* server.remove("gone.md", 9_000);
        yield* server.append({
          path: "deep/er/notes.md",
          sha256: sha("notes"),
          size: 5,
          at: 9_500,
          kept: true,
          hostId: HostId.make("machine-1"),
          threadId: ThreadId.make("t-1"),
          conflict: true,
        });
        yield* server.log.read(WS, "plan.md", 4_000);
        yield* server.agree({ "plan.md": sha("two") });
        yield* server.copier().pass;
      }),
    );
    const before = await onDisk("a", (server) => server.log.after(WS, 0, 100));
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* server.restore;
        expect(yield* server.log.after(WS, 0, 100)).toEqual(before);
        expect(yield* server.log.reads(WS)).toEqual(new Map([["plan.md", 4_000]]));
        yield* Effect.promise(async () => {
          expect(await readFile(join(server.folder, "plan.md"), "utf8")).toBe("two");
          expect(await readFile(join(server.folder, "deep/er/notes.md"), "utf8")).toBe("notes");
          expect(existsSync(join(server.folder, "gone.md"))).toBe(false);
          expect((await stat(join(server.folder, "plan.md"))).mtimeMs).toBe(6_000);
          expect(await readFile(join(server.folder, ".gram-mirror"), "utf8")).toBe(NAME);
          expect(existsSync(join(dir, "b", "shared-sync", MACHINE, `${WS}.json`))).toBe(true);
          expect((await readdir(server.objects)).toSorted()).toEqual(
            ["one", "two", "notes", "gone"].map(sha).toSorted(),
          );
        });
        // What came from the copy isn't sent back to it.
        const sent = puts();
        yield* server.copier().pass;
        expect(puts() - sent).toBe(1);
        expect(copy.versions).toHaveLength(6);
      }),
    );
  });

  it("keeps a file no log has yet, and brings back the others beside it", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one");
        yield* server.write("same.md", "same");
        yield* server.agree({ "plan.md": sha("one"), "same.md": sha("same") });
        yield* server.copier().pass;
      }),
    ).then(() =>
      onDisk("b", (server) =>
        Effect.gen(function* () {
          yield* Effect.promise(async () => {
            await put(join(server.folder, "plan.md"), "mine");
            await put(join(server.folder, "same.md"), "same");
          });
          yield* server.restore;
          yield* Effect.promise(async () => {
            expect(await readFile(join(server.folder, "plan.md"), "utf8")).toBe("mine");
            expect(await readFile(join(server.folder, "same.md"), "utf8")).toBe("same");
            expect(existsSync(join(dir, "b", "shared-sync"))).toBe(false);
          });
          expect(yield* server.log.last(WS)).toBe(2);
        }),
      ),
    ));

  it("brings an older disk forward, its edits and deletes, and says nothing was set aside", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* olderDisk(server);
        yield* server.write("plan.md", "two", 4_000);
        yield* server.remove("gone.md", 5_000);
        yield* server.write("new.md", "new", 6_000);
        yield* server.write("mine.md", "m2", 7_000);
        yield* server.copier().pass;
      }),
    );
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* olderDisk(server);
        yield* Effect.promise(() => put(join(server.folder, "mine.md"), "an edit not logged"));
        yield* server.copier().pass;
        expect(copy.aside).toBe(0);
        expect(yield* server.log.last(WS)).toBe(7);
        yield* Effect.promise(async () => {
          const text = (path: string) => readFile(join(server.folder, path), "utf8");
          expect((await readdir(server.folder)).toSorted()).toEqual([
            "mine.md",
            "new.md",
            "plan.md",
          ]);
          expect(await text("plan.md")).toBe("two");
          expect(await text("mine.md")).toBe("an edit not logged");
        });
      }),
    );
  });

  it("opens nothing it couldn't bring back, and tries again, so the copy is never set aside", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one");
        yield* server.write("notes.md", "notes");
        yield* server.copier().pass;
      }),
    );
    for (const fails of ["/shared/", "/objects/shared/", "/reads"])
      await onDisk(`b${fails.length}`, (server) =>
        Effect.gen(function* () {
          copy.heard = async (call) => {
            copy.status = call.includes(fails) ? 503 : undefined;
          };
          const expected =
            fails === "/objects/shared/" ? Array<number>(20).fill(1000) : [500, 1000, 2000];
          expect((yield* withRetries(Effect.exit(server.restore), expected))._tag).toBe("Failure");
          copy.heard = () => Promise.resolve();
          copy.status = undefined;
          expect((yield* Effect.exit(server.restore))._tag).toBe("Failure");
          expect(yield* server.log.last(WS)).toBe(0);
          expect(existsSync(join(server.folder, "plan.md"))).toBe(false);
        }),
      );
    await onDisk("b9", (server) =>
      Effect.gen(function* () {
        // Another folder that shares no version with the copy is never sent over it.
        yield* server.write("other.md", "other", 9_000);
        yield* server.copier().pass;
        expect(copy.aside).toBe(0);
        expect(copy.versions).toHaveLength(2);
      }),
    );
  }, 60_000);

  it("sets nothing aside when an older disk couldn't be brought forward", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* olderDisk(server);
        yield* server.write("new.md", "new", 4_000);
        yield* server.copier().pass;
      }),
    );
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* olderDisk(server);
        copy.heard = async (call) => {
          copy.status = call.includes("/versions") ? 503 : undefined;
        };
        yield* withRetries(server.copier().pass, [500, 1000, 2000]);
        copy.heard = () => Promise.resolve();
        copy.status = undefined;
        yield* server.copier().lastPass;
        yield* makeSharedCopy(join(dir, "b"), server.log, server.store, {
          startLog: () => Effect.void,
        }).pass;
        expect(copy.aside).toBe(0);
        expect(copy.versions).toHaveLength(4);
      }),
    );
  }, 60_000);

  it("goes on after a change whose answer was lost", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one");
        const copier = server.copier();
        yield* copier.pass;
        copy.versions.push(
          ...(yield* server.write("plan.md", "two").pipe(
            Effect.andThen(server.log.after(WS, 1, 10)),
            Effect.map((versions) =>
              versions.map((each) => ({ ...each, hostId: null, threadId: null, cause: null })),
            ),
          )),
        );
        yield* server.write("plan.md", "three");
        yield* copier.pass;
        expect(copy.versions.map(({ seq }) => seq)).toEqual([1, 2, 3]);
      }),
    ));

  it("brings a folder back sixteen files at a time", async () => {
    const names = Array.from({ length: 40 }, (_, at) => `file-${at}.md`);
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        for (const name of names) yield* server.write(name, name);
        yield* server.copier().pass;
      }),
    );
    let busy = 0;
    let most = 0;
    const { promise: allAsk, resolve: open } = Promise.withResolvers<void>();
    copy.heard = async (call) => {
      if (!call.startsWith("GET /objects/shared/")) return;
      busy += 1;
      most = Math.max(most, busy);
      if (busy === 16) open();
      await allAsk;
      busy -= 1;
    };
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* server.restore;
        expect((yield* Effect.promise(() => readdir(server.folder))).toSorted()).toEqual(
          names.toSorted(),
        );
        expect(most).toBe(16);
      }),
    );
  });

  it("holds two of the largest files at a time", async () => {
    const names = Array.from({ length: 6 }, (_, at) => `big-${at}.bin`);
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        for (const name of names) {
          yield* server.write(name, name);
          yield* server.append({ path: name, sha256: sha(name), size: 64 * 2 ** 20, kept: true });
        }
        yield* server.copier().pass;
      }),
    );
    let busy = 0;
    let most = 0;
    const { promise: bothAsk, resolve: open } = Promise.withResolvers<void>();
    copy.heard = async (call) => {
      if (!call.startsWith("GET /objects/shared/")) return;
      busy += 1;
      most = Math.max(most, busy);
      if (busy === 2) open();
      await bothAsk;
      busy -= 1;
    };
    await onDisk("b", (server) => server.restore);
    expect(most).toBe(2);
  });

  it("goes on for as long as files come, ends a minute after the last, and then asks only for the rest", async () => {
    const names = Array.from({ length: 40 }, (_, at) => `file-${at}.md`);
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        for (const name of names) yield* server.write(name, name);
        yield* server.copier().pass;
      }),
    );
    let asked = 0;
    let served = 10;
    const waiting: Array<() => void> = [];
    copy.heard = async (call) => {
      if (!call.startsWith("GET /objects/shared/")) return;
      asked += 1;
      if (asked > served) await new Promise<void>((resolve) => waiting.push(resolve));
    };
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        let minutes = 0;
        const minute = async () => {
          minutes += 1;
          await vi.waitFor(
            async () =>
              expect((await readdir(server.objects)).filter(isSha256).length).toBe(served),
            { timeout: 20_000 },
          );
          if (minutes > 2) return;
          served += 10;
          for (const serve of waiting.splice(0, 10)) serve();
        };
        const restored = yield* withSleeps(Effect.exit(server.restore), (ms) =>
          ms === 60_000 ? Effect.promise(minute) : undefined,
        );
        expect(restored._tag).toBe("Failure");
        expect(minutes).toBeGreaterThan(2);
        expect(yield* server.log.last(WS)).toBe(0);
      }),
    );
    for (const serve of waiting.splice(0)) serve();
    copy.calls.length = 0;
    copy.heard = () => Promise.resolve();
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* server.restore;
        expect(copy.calls.filter((call) => call.startsWith("GET /objects/shared/")).length).toBe(
          10,
        );
        expect((yield* Effect.promise(() => readdir(server.folder))).toSorted()).toEqual(
          names.toSorted(),
        );
      }),
    );
  });

  it("goes on when the one who asked stops waiting", async () => {
    await onDisk("a", (server) =>
      server.write("plan.md", "plan").pipe(Effect.andThen(server.copier().pass)),
    );
    const { promise: held, resolve: serve } = Promise.withResolvers<void>();
    let asked = 0;
    copy.heard = async (call) => {
      if (!call.startsWith("GET /objects/shared/")) return;
      asked += 1;
      await held;
    };
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        const first = yield* Effect.forkScoped(server.restore);
        yield* Effect.promise(() => vi.waitFor(() => expect(asked).toBe(1)));
        yield* Fiber.interrupt(first);
        serve();
        yield* server.restore;
        expect(asked).toBe(1);
        expect(yield* server.log.last(WS)).toBe(1);
      }),
    );
  });

  it("lets no failing file hold back the others, and sends it later", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        const big = `PUT /objects/shared/${WS}/${sha("big")}`;
        copy.heard = async (call) => {
          copy.status = call === big ? 503 : undefined;
        };
        yield* server.write("big.bin", "big");
        yield* server.write("note.md", "note");
        const copier = server.copier();
        yield* copier.pass;
        expect(copy.versions).toHaveLength(2);
        copy.heard = () => Promise.resolve();
        copy.status = undefined;
        yield* copier.pass;
        expect([...copy.bodies]).toEqual([sha("note")]);
        yield* server.copier().pass;
        expect(copy.bodies.has(sha("big"))).toBe(true);
      }),
    ));

  it("reaches the files behind several that keep failing, and keeps what came of a restore", async () => {
    const bad = Array.from({ length: 7 }, (_, at) => `bad ${at}`);
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        copy.heard = async (call) => {
          copy.status = bad.some((each) => call.endsWith(sha(each))) ? 503 : undefined;
        };
        for (const each of bad) yield* server.write(`${each}.md`, each);
        yield* server.write("good.md", "good");
        const copier = server.copier();
        for (let pass = 0; pass < 8; pass += 1) yield* copier.pass;
        expect([...copy.bodies]).toEqual([sha("good")]);
        copy.heard = () => Promise.resolve();
        copy.status = undefined;
        yield* copier.lastPass;
        expect(copy.bodies.size).toBe(8);
      }),
    );
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        copy.heard = async (call) => {
          copy.status = call.endsWith(sha("bad 0")) ? 503 : undefined;
        };
        expect(
          (yield* withRetries(Effect.exit(server.restore), Array<number>(10).fill(1000)))._tag,
        ).toBe("Failure");
        copy.heard = () => Promise.resolve();
        copy.status = undefined;
        expect(copy.calls.filter((call) => call.endsWith(sha("good"))).length).toBeGreaterThan(0);
        expect(existsSync(join(server.objects, sha("good")))).toBe(true);
      }),
    );
  }, 60_000);

  it("sends the versions at a stop though an upload hangs", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        const stalled = yield* Queue.unbounded<void>();
        copy.heard = (call) => {
          if (!call.endsWith(sha("big"))) return Promise.resolve();
          Queue.offerUnsafe(stalled, undefined);
          return new Promise<void>(() => {});
        };
        yield* server.write("big.bin", "big");
        yield* server.write("note.md", "note");
        // Each hung upload consumes five seconds of the final pass's eight-second budget.
        let elapsed = 0;
        yield* withSleeps(
          server.copier().lastPass,
          (ms) =>
            ms === 5000
              ? Queue.take(stalled).pipe(
                  Effect.map(() => {
                    elapsed += ms;
                  }),
                )
              : undefined,
          () => elapsed,
        );
        expect(elapsed).toBe(10_000);
        expect(copy.calls.filter((call) => call.endsWith(sha("big")))).toHaveLength(2);
        expect(copy.versions).toHaveLength(2);
        expect([...copy.bodies]).toEqual([sha("note")]);
      }),
    ));

  it("sends the versions after a minute of slow uploads, and the rest in the next passes", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        const told: Array<number> = [];
        vi.useFakeTimers({ toFake: ["Date"] });
        copy.heard = async (call) => {
          if (call.startsWith("PUT")) vi.setSystemTime(Date.now() + 40_000);
          if (call.startsWith("POST")) told.push(puts());
        };
        for (const name of ["1", "2", "3", "4", "5"]) yield* server.write(`${name}.md`, name);
        const copier = server.copier();
        yield* copier.pass;
        expect(told).toEqual([2, 2]);
        expect(copy.versions).toHaveLength(5);
        yield* copier.pass;
        yield* copier.pass;
        expect(copy.bodies.size).toBe(5);
      }).pipe(Effect.ensuring(Effect.sync(() => vi.useRealTimers()))),
    ));

  it("puts a file where a folder was", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("a/b/c.md", "deep", 1_000);
        yield* server.copier().pass;
        yield* server.remove("a/b/c.md", 2_000);
        yield* Effect.promise(() => rm(join(server.folder, "a"), { recursive: true }));
        yield* server.write("a", "a file now", 3_000);
        yield* server.copier().pass;
      }),
    );
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* server.write("a/b/c.md", "deep", 1_000);
        yield* server.restore;
        expect(yield* Effect.promise(() => readFile(join(server.folder, "a"), "utf8"))).toBe(
          "a file now",
        );
      }),
    );
  });

  it("follows no link out of the folder, and is not held up by one", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("data/plan.md", "one", 1_000);
        yield* server.agree({ "data/plan.md": sha("one") });
        yield* server.copier().pass;
        yield* server.remove("data/plan.md", 2_000);
        yield* server.write("other.md", "other", 3_000);
        yield* server.copier().pass;
      }),
    );
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        const outside = join(dir, "outside");
        yield* Effect.promise(async () => {
          await put(join(outside, "plan.md"), "one");
          await mkdir(server.folder, { recursive: true });
          await symlink(outside, join(server.folder, "data"));
          await symlink(join(dir, "nowhere"), join(server.folder, "dangling"));
        });
        yield* server.append({ path: "data/plan.md", sha256: sha("one"), size: 3, kept: true });
        yield* server.restore;
        expect(yield* server.log.last(WS)).toBe(3);
        expect(existsSync(join(outside, "plan.md"))).toBe(true);
        expect(existsSync(join(server.folder, "other.md"))).toBe(true);
      }),
    );
  });

  it("finishes one that was cut off after the files were written", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one", 1_000);
        yield* server.write("deep/notes.md", "notes", 2_000);
        yield* server.agree({ "plan.md": sha("one"), "deep/notes.md": sha("notes") });
        yield* server.copier().pass;
      }),
    );
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => put(join(server.folder, "plan.md"), "one"));
        yield* server.restore;
        expect(yield* server.log.last(WS)).toBe(2);
        expect(existsSync(join(server.folder, "deep/notes.md"))).toBe(true);
        expect(existsSync(join(dir, "b", "shared-sync", MACHINE, `${WS}.json`))).toBe(true);
      }),
    );
  });

  it("carries on past contents and versions the copy can't take", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        copy.refuses.add(`shared/${WS}/${sha("damaged")}`);
        yield* server.write("bad.md", "damaged");
        yield* server.append({ path: "odd.md", sha256: "not-a-hash", conflict: true });
        yield* server.write("good.md", "good");
        const copier = server.copier();
        yield* copier.pass;
        expect([...copy.bodies]).toEqual([sha("good")]);
        expect(copy.versions.map(({ seq }) => seq)).toEqual([1, 3]);
        yield* server.append({ path: "odd.md", sha256: "nor-this", conflict: true });
        yield* copier.pass;
        yield* server.write("later.md", "later");
        yield* copier.pass;
        expect(copy.versions.map(({ seq }) => seq)).toEqual([1, 3, 5]);
        expect(puts()).toBe(3);
      }),
    ));

  it("sends no version logged while the contents were on their way", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one");
        const run = Effect.runPromiseWith(yield* Effect.context());
        copy.heard = async (call) => {
          if (!call.startsWith("PUT")) return;
          copy.heard = () => Promise.resolve();
          await run(server.write("plan.md", "two"));
        };
        const copier = server.copier();
        yield* copier.pass;
        expect(copy.versions).toMatchObject([{ seq: 1, sha256: sha("one") }]);
        yield* copier.pass;
        expect(copy.versions).toHaveLength(2);
        expect(copy.bodies.has(sha("two"))).toBe(true);
      }),
    ));

  it("drops the agreements of machines that are gone, and of a folder's earlier name", () =>
    onDisk("a", (server) =>
      Effect.gen(function* () {
        const gone = `shared-sync/${Buffer.from("machine-0").toString("hex")}/${WS}.json`;
        const others = `shared-sync/${MACHINE}/ws-10.json`;
        copy.objects.set(gone, Buffer.from('{"files":{},"server":"before"}'));
        copy.objects.set(others, Buffer.from("{}"));
        yield* server.write("plan.md", "one");
        yield* server.agree({ "plan.md": sha("one") });
        yield* server.copier().pass;
        expect([...copy.objects.keys()].filter((key) => key.startsWith("shared-sync/"))).toEqual([
          others,
          `shared-sync/${MACHINE}/${WS}.json`,
        ]);
      }),
    ));

  it("brings back the newest version whose contents the copy has", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one");
        yield* server.write("plan.md", "two");
        yield* server.write("x", "a file");
        yield* server.append({ path: "x/y.md", sha256: sha("one"), size: 3, kept: true });
        yield* server.copier().pass;
      }),
    );
    copy.objects.delete(`shared/${WS}/${sha("two")}`);
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* server.restore;
        yield* Effect.promise(async () => {
          expect(await readFile(join(server.folder, "plan.md"), "utf8")).toBe("one");
          expect(await readFile(join(server.folder, "x/y.md"), "utf8")).toBe("one");
        });
      }),
    );
  });

  it("names the folder anew when a file didn't come back, so no machine takes it for deleted", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one");
        yield* server.write("lost.md", "lost");
        yield* server.agree({ "plan.md": sha("one"), "lost.md": sha("lost") });
        yield* server.copier().pass;
      }),
    );
    copy.objects.delete(`shared/${WS}/${sha("lost")}`);
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* server.restore;
        expect(yield* Effect.promise(() => readdir(server.folder))).toEqual(["plan.md"]);
        expect(existsSync(join(dir, "b", "shared-sync"))).toBe(false);
      }),
    );
  });

  it("sets aside what an older disk doesn't know, and goes on from there", async () => {
    await onDisk("a", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one", 1_000);
        yield* server.write("plan.md", "two", 2_000);
        yield* server.write("plan.md", "three", 3_000);
        yield* server.copier().pass;
      }),
    );
    await onDisk("b", (server) =>
      Effect.gen(function* () {
        yield* server.write("plan.md", "one", 1_000);
        yield* server.write("plan.md", "other", 2_500);
        yield* server.copier().pass;
        expect(copy.aside).toBe(2);
        expect(copy.versions).toMatchObject([{ seq: 1 }, { seq: 2, sha256: sha("other") }]);
      }),
    );
  });

  it("sends what was written just before the server stops", async () => {
    const root = join(dir, "live");
    const embedding = Layer.succeed(
      Embedding,
      Embedding.of({
        config: { objectStore: { url: copy.url, token: TOKEN } },
        on: Effect.succeed(true),
      } as unknown as Embedding["Service"]),
    );
    const base = sqliteRecords.pipe(
      Layer.provideMerge(SqliteMigrator.layer(migratorOptions(migrations))),
      Layer.provideMerge(durableSqliteLayer({ filename: join(dir, "live.db") })),
      Layer.provideMerge(Layer.succeed(ServerConfig)({ dataDir: root } as ServerConfig["Service"])),
      Layer.provideMerge(embedding),
    );
    const live = SharedCopyLive.pipe(
      Layer.provideMerge(
        Layer.effect(SharedFolders)(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* makeSharedFolders(
              root,
              { get: () => Effect.die("no machines") },
              "1 hour",
              undefined,
              undefined,
              { log: sharedLog(sql), threads: Effect.succeed([]) },
            );
          }),
        ),
      ),
      Layer.provideMerge(base),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT OR IGNORE INTO workspaces (id, created_at, data) VALUES (${WS}, 1, '{}')`;
        const folder = yield* (yield* SharedFolders).folderOf(WS);
        yield* Effect.promise(() => put(join(folder!, "last.md"), "last words"));
        const settled = yield* (yield* SharedFolders).settle.pipe(
          Effect.timeoutOption("4 seconds"),
        );
        expect(settled._tag).toBe("Some");
        yield* Effect.promise(() => put(join(folder!, "last.md"), "very last words"));
      }).pipe(Effect.provide(live), Effect.scoped),
    );
    expect(copy.versions.at(-1)).toMatchObject({ path: "last.md", sha256: sha("very last words") });
    expect(copy.bodies.has(sha("very last words"))).toBe(true);
  });

  describe("a session that opens while the folder here is still being brought back", () => {
    const MIRROR = "host";
    const opening = (
      disk: string,
      during: (session: Fiber.Fiber<string | undefined>, looks: () => number) => Promise<void>,
    ) =>
      onDisk(disk, (server) =>
        Effect.gen(function* () {
          const back = yield* Deferred.make<void>();
          const plain = sharedOnHost(join(dir, MIRROR));
          let looks = 0;
          const shared = {
            ...plain,
            list: (id: WorkspaceId) =>
              plain.list(id).pipe(Effect.tap(() => Effect.sync(() => looks++))),
          };
          const folders = yield* makeSharedFolders(
            join(dir, disk),
            { get: (id) => Effect.succeed({ id, shared } as unknown as WorkerHost) },
            "20 millis",
            { round: "10 seconds", firstCopy: "10 seconds", here: "50 millis" },
            undefined,
            {
              log: server.log,
              threads: Effect.succeed([]),
              ready: () => Deferred.await(back),
            },
          );
          const session = yield* Effect.forkScoped(
            folders.forSession({
              id: ThreadId.make("t-1"),
              workspaceId: WS,
              checkout: { kind: "main", path: "/work", hostId: HostId.make("machine-1") },
            } as unknown as Thread),
          );
          yield* Effect.promise(() => during(session, () => looks));
          yield* Effect.promise(() => put(join(server.folder, "newer.md"), "from the copy"));
          yield* Deferred.succeed(back, undefined);
          expect(yield* Fiber.join(session)).toBe(join(dir, MIRROR, WS));
          const inStepAtOpen = existsSync(join(dir, MIRROR, WS, "newer.md"));
          yield* Effect.promise(() =>
            vi.waitFor(
              async () =>
                expect(await readFile(join(dir, MIRROR, WS, "newer.md"), "utf8")).toBe(
                  "from the copy",
                ),
              { timeout: 10_000, interval: 10 },
            ),
          );
          return { folder: server.folder, inStepAtOpen };
        }),
      );

    it("gets its machine's earlier copy at once, which is brought in step after", async () => {
      await put(join(dir, MIRROR, WS, "plan.md"), "written on the machine");
      const { folder } = await opening("cell", async (session) => {
        await vi.waitFor(() => expect(session.pollUnsafe()).toBeDefined(), { timeout: 10_000 });
        expect(await readFile(join(dir, MIRROR, WS, "plan.md"), "utf8")).toBe(
          "written on the machine",
        );
      });
      await vi.waitFor(async () =>
        expect(await readFile(join(dir, MIRROR, WS, "plan.md"), "utf8")).toBe(
          await readFile(join(folder, "plan.md"), "utf8"),
        ),
      );
    });

    const onEarlierCopy = <A>(
      ready: () => Effect.Effect<void>,
      during: (
        folders: SharedFoldersShape,
        server: ReturnType<typeof serverOn>,
      ) => Effect.Effect<A, never, Scope.Scope>,
    ) =>
      onDisk("cell", (server) =>
        Effect.gen(function* () {
          const shared = sharedOnHost(join(dir, MIRROR));
          const folders = yield* makeSharedFolders(
            join(dir, "cell"),
            { get: (id) => Effect.succeed({ id, shared } as unknown as WorkerHost) },
            "20 millis",
            { round: "10 seconds", firstCopy: "10 seconds", here: "50 millis" },
            undefined,
            { log: server.log, threads: Effect.succeed([]), ready },
          );
          const path = yield* folders.forSession({
            id: ThreadId.make("t-1"),
            workspaceId: WS,
            checkout: { kind: "main", path: "/work", hostId: HostId.make("machine-1") },
          } as unknown as Thread);
          expect(path).toBe(join(dir, MIRROR, WS));
          return yield* during(folders, server);
        }),
      );

    it("says so when a write on the earlier copy replaces a newer version", async () => {
      const plan = join(dir, MIRROR, WS, "plan.md");
      const mine = join(dir, MIRROR, WS, "mine.md");
      await put(plan, "v1\n");
      await put(mine, "v1\n");
      const back = Deferred.makeUnsafe<void>();
      const said: SharedNotice[] = [];
      await onEarlierCopy(
        () => Deferred.await(back),
        (folders, server) =>
          Effect.gen(function* () {
            yield* Effect.forkScoped(
              Stream.runForEach(folders.notices, (notice) => Effect.sync(() => said.push(notice))),
              { startImmediately: true },
            );
            yield* Effect.promise(async () => {
              await put(join(server.folder, "plan.md"), "v1\nfrom another machine\n");
              await put(join(server.folder, "mine.md"), "v1\n");
              await put(plan, "v1\nfrom this one\n");
              await put(mine, "v1\nmore\n");
              const later = Date.now() / 1000 + 5;
              for (const written of [plan, mine]) await utimes(written, later, later);
            });
            yield* Deferred.succeed(back, undefined);
            yield* Effect.promise(() =>
              vi.waitFor(() => expect(said).toHaveLength(1), { timeout: 10_000, interval: 10 }),
            );
            const held = yield* Effect.promise(() =>
              readFile(join(server.folder, "plan.md"), "utf8"),
            );
            expect(held).toBe("v1\nfrom this one\n");
          }),
      );
      expect(said[0]).toMatchObject({ kind: "replaced", workspaceId: WS });
      expect(said[0]!.text).toContain("<shared>/plan.md while");
    });

    it("gets the earlier copy too when bringing it back fails at once", async () => {
      await put(join(dir, MIRROR, WS, "plan.md"), "v1\n");
      await onEarlierCopy(
        () => Effect.die(new Error("the copy can't be reached")),
        () => Effect.void,
      );
    });

    it("gives nothing to a thread its profile keeps from it, by its tools either", async () => {
      await put(join(dir, MIRROR, WS, "plan.md"), "v1\n");
      await onEarlierCopy(
        () => Effect.void,
        (folders) =>
          Effect.gen(function* () {
            const kept = {
              id: ThreadId.make("t-2"),
              workspaceId: WS,
              checkout: { kind: "main", path: "/work", hostId: HostId.make("machine-1") },
              profile: { charter: "Read it.", sharedFolder: "none" },
            } as unknown as Thread;
            expect(yield* folders.forSession(kept)).toBeUndefined();
            expect(yield* folders.placesOf(kept)).toBeUndefined();
            expect(yield* folders.statusOf(kept)).toBeUndefined();
            expect(yield* folders.filesUnder(kept, "")).toBeUndefined();
            const removed = yield* Effect.exit(folders.manage.remove(kept, { paths: ["plan.md"] }));
            expect(removed._tag).toBe("Failure");
          }),
      );
    });

    it("waits for it on a machine with no copy", async () => {
      const { inStepAtOpen } = await opening("cell", async (session, looks) => {
        await vi.waitFor(() => expect(looks()).toBe(1), { timeout: 10_000 });
        expect(session.pollUnsafe()).toBeUndefined();
      });
      expect(inStepAtOpen).toBe(true);
    });
  });
});
