/* oxlint-disable anti-slop/no-module-mocking -- runs a racing writer between two of a tool's file moves, and watches or fails the store's flushes to disk */
import { SqliteMigrator } from "@effect/sql-sqlite-node";
import {
  HostId,
  HostUnavailable,
  InvalidState,
  type Thread,
  ThreadId,
  WorkspaceId,
} from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharedManageTools } from "../app-tools/file-tools.ts";
import { bindAppTools } from "../app-tools/registry.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { durableSqliteLayer } from "../persistence/durable-commit.ts";
import { migrations, migratorOptions } from "../persistence/migrations.ts";
import { clonedTestDatabase } from "../persistence/test-database.ts";
import { SqlClient } from "../platform/unstable.ts";
import { sharedOnHost } from "./host-shared.ts";
import { SHARED_LIST_BYTES_MAX, sharedManage } from "./manage.ts";
import { makeSharedFolders } from "./shared-folders.ts";
import type { SharedVersion } from "./shared-log.ts";
import { sharedLog } from "../persistence/shared-log-rows.ts";
import { makeSharedStore, SHARED_STORE_DIR } from "./shared-store.ts";
import type { SharedStore } from "./store-contract.ts";
import { SHARED_DELETE_FREE } from "./sync.ts";
import { sharedTree, type SharedTree } from "./tree.ts";

/** Hooks into the tree's and the store's own file moves and flushes. */
const files = vi.hoisted(() => ({
  /** Run before or after a rename or a link, with its two paths. */
  move: undefined as
    | undefined
    | ((
        when: "before" | "after",
        op: "rename" | "link",
        from: string,
        to: string,
      ) => Promise<void>),
  /** Run before a file or folder opened at `path` is flushed to disk; may throw. */
  flush: undefined as undefined | ((path: string) => void | Promise<void>),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>();
  const moved =
    (op: "rename" | "link") =>
    async (from: string, to: string): Promise<void> => {
      await files.move?.("before", op, from, to);
      await real[op](from, to);
      await files.move?.("after", op, from, to);
    };
  const open = (async (...args: Parameters<typeof real.open>) => {
    const handle = await real.open(...args);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      await files.flush?.(String(args[0]));
      await sync();
    };
    return handle;
  }) as typeof real.open;
  return { ...real, rename: moved("rename"), link: moved("link"), open };
});

let dir: string;
const REMOTE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");
const ORCHESTRATOR = ThreadId.make("t-orchestrator");
const WORKER = ThreadId.make("t-worker");

const orchestrator = {
  id: ORCHESTRATOR,
  title: "Orchestrator",
  role: "orchestrator",
  workspaceId: WS,
  checkout: { path: "/work" },
} as unknown as Thread;
const worker = {
  id: WORKER,
  title: "Worker",
  workspaceId: WS,
  checkout: { path: "/work", hostId: REMOTE },
} as unknown as Thread;
const threads = [orchestrator, worker];

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-writes-"));
});
afterEach(async () => {
  files.move = undefined;
  files.flush = undefined;
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** The database as the server opens it: a tool's log entries are committed to disk through it. */
const database = (filename: string) =>
  SqliteMigrator.layer(migratorOptions(migrations)).pipe(
    Layer.provideMerge(durableSqliteLayer({ filename })),
  );

const clonedDatabase = Layer.unwrap(Effect.map(clonedTestDatabase, database));

const run = <A>(
  effect: Effect.Effect<A, unknown, SqlClient.SqlClient | Scope.Scope>,
  filename?: string,
) =>
  Effect.runPromise(
    Effect.scoped(effect).pipe(
      Effect.provide(filename === undefined ? clonedDatabase : database(filename)),
    ),
  );

const promised = <A>(make: () => Promise<A>) => Effect.promise(make);

const eventually = <A>(read: Effect.Effect<A, unknown>, done: (a: A) => boolean, within = 8000) =>
  Effect.gen(function* () {
    let last = yield* read;
    for (let waited = 0; !done(last) && waited < within; waited += 25) {
      yield* Effect.sleep("25 millis");
      last = yield* read;
    }
    return last;
  });

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

const put = async (root: string, path: string, text: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};

const textsUnder = async (root: string): Promise<string[]> => {
  const out: string[] = [];
  const walk = async (folder: string) => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const at = join(folder, entry.name);
      if (entry.isDirectory()) await walk(at);
      else if (entry.isFile()) out.push(await readFile(at, "utf8"));
    }
  };
  await walk(root);
  return out;
};

/** The folders with a log, the worker on `REMOTE`, the orchestrator on the control plane. */
const setUp = (options: { every?: Duration.Input; maxBytes?: number } = {}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO workspaces (id, created_at, data) VALUES (${WS}, 1, '{}')`;
    const shared = sharedOnHost(join(dir, "host"));
    const get = (id: HostId) =>
      id === REMOTE
        ? Effect.succeed({ id, shared } as unknown as WorkerHost)
        : Effect.fail(new HostUnavailable({ hostId: id, message: "away" }));
    const f = yield* makeSharedFolders(
      join(dir, "data"),
      { get },
      "1 hour",
      { round: "10 seconds", firstCopy: "10 seconds" },
      { steps: 500, within: "20 seconds" },
      {
        log: sharedLog(sql),
        threads: Effect.succeed(threads),
        every: options.every ?? "30 millis",
        ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      },
    );
    const own = (yield* f.folderOf(WS))!;
    yield* f.forSession(worker);
    const there = join(dir, "host", WS);
    const log = sharedLog(sql);
    const inStep = Effect.gen(function* () {
      yield* (yield* f.placesOf(worker))!.inStep;
    });
    const latest = (path: string) =>
      log.latest(WS).pipe(Effect.map((all): SharedVersion | undefined => all.get(path)));
    const logged = (path: string, text: string) =>
      eventually(latest(path), (entry) => entry?.sha256 === sha(text));
    const store = {
      getThread: (id: ThreadId) => Effect.succeed(id === WORKER ? worker : orchestrator),
    };
    /** A tool as a session calls it: its input decoded as the MCP binding does. */
    const call = (name: string, threadId: ThreadId, input: unknown) =>
      bindAppTools(sharedManageTools(store, f), threadId)
        .find((tool) => tool.descriptor.name === name)!
        .run(input);
    return { f, own, there, log, inStep, latest, logged, call, sql };
  });

const objects = (data = "data") => join(dir, data, SHARED_STORE_DIR, WS, "objects");
const inStore = (text: string, data = "data") => readFile(join(objects(data), sha(text)), "utf8");
const holds = (text: string, data = "data") => exists(join(objects(data), sha(text)));

/**
 * One store over the control plane's folder at `<dir>/<name>/<WS>`, with no machines: `wrap` sees
 * the tree's calls, as a listing that fails would.
 */
const bareStore = (
  options: {
    readonly name?: string;
    readonly folderBytes?: number;
    readonly storeBytes?: number;
    readonly keepFor?: Duration.Input;
    readonly every?: Duration.Input;
    readonly wrap?: (tree: SharedTree) => SharedTree;
  } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT OR IGNORE INTO workspaces (id, created_at, data) VALUES (${WS}, 1, '{}')`;
    const root = join(dir, options.name ?? "bare", WS);
    let store: SharedStore | undefined;
    const tree = sharedTree(root, options.folderBytes, {
      claimReplaced: (held, size) =>
        store?.claimReplaced(WS, held, size) ?? Promise.resolve(undefined),
    });
    yield* tree.open;
    store = yield* makeSharedStore(join(dir, "bare-data"), {
      log: sharedLog(sql),
      threads: Effect.succeed(threads),
      trouble: () => Effect.void,
      every: options.every ?? "30 millis",
      ...(options.storeBytes === undefined ? {} : { maxBytes: options.storeBytes }),
      ...(options.keepFor === undefined ? {} : { keepFor: options.keepFor }),
    });
    const log = sharedLog(sql);
    yield* store.watch(WS, options.wrap?.(tree) ?? tree);
    const manage = sharedManage({
      store,
      log,
      rootOf: () => Effect.succeed(root),
      folderOf: () => Effect.succeed(root),
      rounds: new Map(),
      threads: Effect.succeed(threads),
    });
    const latest = (path: string) => log.latest(WS).pipe(Effect.map((all) => all.get(path)));
    const logged = (path: string, text: string) =>
      eventually(latest(path), (entry) => entry?.sha256 === sha(text));
    const versionOf = (path: string, text: string) =>
      log
        .history(WS, path)
        .pipe(Effect.map((all) => all.find((entry) => entry.sha256 === sha(text))!.seq));
    return { root, log, manage, latest, logged, versionOf, tree, sql };
  });

const bare = "bare-data";
const intoHeld = (to: string) => to.includes(".held/");
const fromIncoming = (from: string) => from.includes(".gram-incoming");

describe("shared_rm and shared_restore", () => {
  it("delete a file everywhere through the trash, keep its body, and restore it", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        yield* promised(() => put(s.own, "notes/plan.md", "the plan"));
        yield* s.logged("notes/plan.md", "the plan");
        yield* s.inStep;
        expect(yield* promised(() => exists(join(s.there, "notes/plan.md")))).toBe(true);

        const removed = yield* s.call("shared_rm", ORCHESTRATOR, {
          paths: ["<shared>/notes/plan.md"],
        });
        expect(removed).toMatchObject({ deleted: 1, paths: ["<shared>/notes/plan.md"] });
        expect(yield* promised(() => exists(join(s.own, "notes/plan.md")))).toBe(false);
        expect(yield* promised(() => textsUnder(join(s.own, ".gram-trash")))).toEqual(["the plan"]);
        expect(yield* promised(() => inStore("the plan"))).toBe("the plan");
        expect(yield* s.latest("notes/plan.md")).toMatchObject({
          sha256: undefined,
          cause: "rm",
          threadId: ORCHESTRATOR,
        });
        yield* s.inStep;
        expect(yield* promised(() => exists(join(s.there, "notes/plan.md")))).toBe(false);

        const restored = yield* s.call("shared_restore", WORKER, { path: "notes/plan.md" });
        expect(restored).toMatchObject({ restored: [{ path: "<shared>/notes/plan.md" }] });
        expect(yield* promised(() => readFile(join(s.own, "notes/plan.md"), "utf8"))).toBe(
          "the plan",
        );
        expect(yield* s.latest("notes/plan.md")).toMatchObject({
          sha256: sha("the plan"),
          cause: "restore",
        });
        yield* s.inStep;
        expect(yield* promised(() => readFile(join(s.there, "notes/plan.md"), "utf8"))).toBe(
          "the plan",
        );
      }),
    );
  }, 20_000);

  it("keeps the newer current version a restore replaces, so it can be put back in turn", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        yield* promised(() => put(s.own, "verdict.md", "first"));
        yield* s.logged("verdict.md", "first");
        const first = (yield* s.latest("verdict.md"))!.seq;
        yield* promised(() => put(s.own, "verdict.md", "second"));
        yield* s.logged("verdict.md", "second");
        yield* promised(() => put(s.own, "verdict.md", "newest, unlogged"));

        yield* s.call("shared_restore", ORCHESTRATOR, { path: "verdict.md", version: first });
        expect(yield* promised(() => readFile(join(s.own, "verdict.md"), "utf8"))).toBe("first");
        expect(yield* promised(() => inStore("newest, unlogged"))).toBe("newest, unlogged");
        const history = (yield* s.call("shared_history", WORKER, { path: "verdict.md" })) as {
          versions: ReadonlyArray<{ version: number; change: string; bodyKept?: boolean }>;
        };
        expect(history.versions.map((v) => v.change)).toEqual([
          "restored",
          "written",
          "written",
          "written",
        ]);
        const newest = history.versions[1]!;
        expect(newest.bodyKept).toBe(true);
        yield* s.call("shared_restore", WORKER, { path: "verdict.md", version: newest.version });
        expect(yield* promised(() => readFile(join(s.own, "verdict.md"), "utf8"))).toBe(
          "newest, unlogged",
        );
      }),
    );
  });

  it("refuses paths outside the folder or through a link, touching nothing outside", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        const outside = join(dir, "outside");
        yield* promised(async () => {
          await put(outside, "secret.txt", "not shared");
          await symlink(outside, join(s.own, "link"));
          await put(s.own, "kept.md", "kept");
        });
        yield* s.logged("kept.md", "kept");
        for (const input of [
          { paths: ["../outside/secret.txt"] },
          { paths: ["<shared>/../x"] },
          { paths: [".gram-trash"] },
          { paths: ["notes/.env"] },
          { paths: ["/etc/hosts"] },
          { paths: ["link/secret.txt"] },
          { prefix: "link" },
          { prefix: "<shared>/" },
          { paths: ["kept.md"], prefix: "x" },
          { paths: ["kept.md"], after: "a" },
        ]) {
          const refused = yield* s.call("shared_rm", ORCHESTRATOR, input).pipe(Effect.flip);
          expect(refused, JSON.stringify(input)).toMatchObject({ _tag: "AppToolError" });
        }
        expect(yield* promised(() => readFile(join(outside, "secret.txt"), "utf8"))).toBe(
          "not shared",
        );
        expect(yield* promised(() => exists(join(s.own, "kept.md")))).toBe(true);
      }),
    );
  });

  it("leaves a file whose folder was swapped for a link since it was listed", async () => {
    await run(
      Effect.gen(function* () {
        const outside = join(dir, "outside");
        yield* promised(() => put(outside, "a.md", "a"));
        const s = yield* bareStore({ every: "1 hour" });
        yield* promised(() => put(s.root, "notes/a.md", "a"));
        // Swapped once the call has listed the folder and kept the body, before it acts.
        files.flush = async (path) => {
          if (path !== objects(bare)) return;
          files.flush = undefined;
          await rename(join(s.root, "notes"), join(dir, "moved-notes"));
          await symlink(outside, join(s.root, "notes"));
        };
        const answer = yield* s.manage.remove(orchestrator, { paths: ["notes/a.md"] });
        expect(files.flush).toBeUndefined();
        expect(answer).toMatchObject({ deleted: 0, skipped: [{ path: "<shared>/notes/a.md" }] });
        expect(yield* promised(() => readFile(join(outside, "a.md"), "utf8"))).toBe("a");
        expect(yield* promised(() => readdir(outside))).toEqual(["a.md"]);
      }),
    );
  });

  it("lets no worker delete or archive, not even what the log puts down to it", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        yield* promised(() => put(s.there, "workers.md", "the worker's"));
        yield* s.inStep;
        yield* s.logged("workers.md", "the worker's");
        expect((yield* s.latest("workers.md"))?.threadId).toBe(WORKER);
        for (const [name, input] of [
          ["shared_rm", { paths: ["workers.md"] }],
          ["shared_archive", { prefix: "workers.md" }],
        ] as const) {
          const refused = yield* s.call(name, WORKER, input).pipe(Effect.flip);
          expect(refused).toMatchObject({ _tag: "AppToolError" });
        }
        expect(yield* promised(() => exists(join(s.own, "workers.md")))).toBe(true);
      }),
    );
  });
});

describe("shared_archive", () => {
  it("takes a large folder off the machine without the sync copying it back, and restores it", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        const count = SHARED_DELETE_FREE + 10;
        yield* promised(async () => {
          for (let i = 0; i < count; i++) await put(s.there, `frames/${i}.png`, `frame ${i}`);
          await put(s.there, "notes.md", "stays");
        });
        yield* s.inStep;
        yield* s.logged(`frames/${count - 1}.png`, `frame ${count - 1}`);
        expect(
          yield* s.call("shared_archive", ORCHESTRATOR, { prefix: "<shared>/frames" }),
        ).toMatchObject({ archived: count });
        yield* s.inStep;
        yield* s.inStep;
        expect(yield* promised(() => readdir(join(s.there, "frames")).catch(() => []))).toEqual([]);
        expect(yield* promised(() => readdir(join(s.own, "frames")).catch(() => []))).toEqual([]);
        expect(
          ((yield* s.call("shared_ls", ORCHESTRATOR, { archived: true })) as { total: number })
            .total,
        ).toBe(count);
        expect(yield* s.call("shared_restore", ORCHESTRATOR, { prefix: "frames" })).toMatchObject({
          restored: count,
        });
        yield* s.inStep;
        expect((yield* promised(() => readdir(join(s.there, "frames")))).length).toBe(count);
      }),
    );
  }, 30_000);
});

describe("a restore that a writer races", () => {
  it("leaves a file the writer made at the path after the restore looked", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore({ every: "1 hour" });
        yield* promised(() => put(s.root, "plan.md", "deleted earlier"));
        yield* s.manage.remove(orchestrator, { paths: ["plan.md"] });
        files.move = async (when, _op, from, to) => {
          if (when !== "before" || !fromIncoming(from) || !to.endsWith("plan.md")) return;
          files.move = undefined;
          await writeFile(join(s.root, "plan.md"), "written meanwhile");
        };
        const refused = yield* s.manage
          .restore(orchestrator, { path: "plan.md" })
          .pipe(Effect.flip);
        expect(files.move).toBeUndefined();
        expect(refused._tag).toBe("SharedRefused");
        expect(yield* promised(() => readFile(join(s.root, "plan.md"), "utf8"))).toBe(
          "written meanwhile",
        );
      }),
    );
  });

  it("loses neither version when the writer saves over the file mid-restore", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore();
        yield* promised(() => put(s.root, "plan.md", "first"));
        yield* s.logged("plan.md", "first");
        yield* promised(() => put(s.root, "plan.md", "second"));
        yield* s.logged("plan.md", "second");
        const first = yield* s.versionOf("plan.md", "first");
        files.move = async (when, _op, from, to) => {
          if (when !== "before" || !fromIncoming(from) || !to.endsWith("plan.md")) return;
          files.move = undefined;
          // An editor's save: a new file renamed over the path.
          await writeFile(join(dir, "saving"), "the writer's save");
          await rename(join(dir, "saving"), join(s.root, "plan.md"));
        };
        yield* s.manage
          .restore(orchestrator, { path: "plan.md", version: first })
          .pipe(Effect.ignore);
        expect(files.move).toBeUndefined();
        expect(yield* promised(() => readFile(join(s.root, "plan.md"), "utf8"))).toBe(
          "the writer's save",
        );
        expect(yield* promised(() => inStore("second", bare))).toBe("second");
        expect(yield* promised(() => inStore("first", bare))).toBe("first");
      }),
    );
  });
});

describe("what the store says it keeps", () => {
  it("is on disk, body then folder, before the tombstone is logged and the file moves", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore({ every: "1 hour", storeBytes: 2 ** 20 });
        yield* promised(() => put(s.root, "a.md", "kept first"));
        const order: string[] = [];
        files.flush = (path) => {
          if (path.includes(".partial-")) order.push("body flushed");
          else if (path === objects(bare)) order.push("folder flushed");
        };
        const seen: Array<{ tombstone: boolean; kept: boolean }> = [];
        files.move = async (when, op, from, to) => {
          if (when !== "before" || op !== "rename") return;
          if (from.includes(".partial-")) order.push("body named");
          if (!intoHeld(to)) return;
          order.push("file moved");
          const latest = await Effect.runPromise(s.latest("a.md"));
          seen.push({
            tombstone: latest?.sha256 === undefined && latest?.cause === "rm",
            kept: (await readFile(join(objects(bare), sha("kept first")), "utf8")) === "kept first",
          });
        };
        expect(yield* s.manage.remove(orchestrator, { paths: ["a.md"] })).toMatchObject({
          deleted: 1,
        });
        expect(order.slice(0, 3)).toEqual(["body flushed", "body named", "folder flushed"]);
        expect(order.at(-1)).toBe("file moved");
        expect(seen).toEqual([{ tombstone: true, kept: true }]);
      }),
    );
  });

  it("leaves the file when the body can't be flushed to disk", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore({ every: "1 hour" });
        yield* promised(() => put(s.root, "a.md", "stays"));
        yield* promised(() => put(s.root, "b.md", "also stays"));
        files.flush = (path) => {
          if (path === objects(bare))
            throw Object.assign(new Error("synthetic: the disk failed"), { code: "EIO" });
        };
        const answer = yield* s.manage.remove(orchestrator, { paths: ["a.md", "b.md"] });
        expect(answer).toMatchObject({ deleted: 0 });
        expect(yield* promised(() => readFile(join(s.root, "a.md"), "utf8"))).toBe("stays");
        expect(yield* promised(() => readFile(join(s.root, "b.md"), "utf8"))).toBe("also stays");
        expect((yield* s.latest("a.md"))?.sha256).toBe(sha("stays"));
      }),
    );
  });

  it("is checked against its hash before a delete relies on a body found already there", async () => {
    await run(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const before = yield* bareStore();
            yield* promised(() => put(before.root, "a.md", "the real bytes"));
            yield* before.logged("a.md", "the real bytes");
            yield* eventually(
              promised(() => holds("the real bytes", bare)),
              (there) => there,
            );
          }),
        );
        // As after a power loss that kept the body's name but not its bytes.
        yield* promised(() => writeFile(join(objects(bare), sha("the real bytes")), "torn"));
        const s = yield* bareStore({ every: "1 hour" });
        expect(yield* s.manage.remove(orchestrator, { paths: ["a.md"] })).toMatchObject({
          deleted: 1,
        });
        expect(yield* promised(() => inStore("the real bytes", bare))).toBe("the real bytes");
      }),
    );
  });

  it("logs a tool's delete in a commit that is on disk before the file moves", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore();
        yield* promised(() => put(s.root, "a.md", "a"));
        yield* s.logged("a.md", "a");
        // Sees the connection's own setting as the tombstone is written, before it commits.
        yield* s.sql`CREATE TRIGGER tombstone_on_disk BEFORE INSERT ON shared_log
          WHEN NEW.cause IN ('rm', 'archive') BEGIN
            SELECT CASE WHEN (SELECT synchronous FROM pragma_synchronous) != 2
              THEN RAISE(ABORT, 'a tombstone was logged without a flush to disk') END;
          END`;
        expect(yield* s.manage.remove(orchestrator, { paths: ["a.md"] })).toMatchObject({
          deleted: 1,
        });
        expect(yield* s.sql`PRAGMA synchronous`).toEqual([{ synchronous: 1 }]);
      }),
      join(dir, "gram.db"),
    );
  });
});

describe("what is listed as archived", () => {
  it("isn't taken as restorable for an older body the trash holds at its path", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore({ every: "1 hour" });
        yield* promised(() => put(s.root, "old/a.md", "an older body"));
        yield* s.manage.remove(orchestrator, { paths: ["old/a.md"] });
        yield* Effect.sleep("5 millis");
        yield* promised(() => put(s.root, "old/a.md", "the archived body"));
        yield* s.manage.archive(orchestrator, { prefix: "old" });
        // The store dropped the archived body for room, and the trash lost its newer bin.
        yield* promised(async () => {
          await rm(join(objects(bare), sha("the archived body")));
          const bins = (await readdir(join(s.root, ".gram-trash"))).toSorted();
          await rm(join(s.root, ".gram-trash", bins.at(-1)!), { recursive: true });
        });
        expect(yield* promised(() => textsUnder(join(s.root, ".gram-trash")))).toEqual([
          "an older body",
        ]);
        expect(yield* s.manage.ls(orchestrator, { archived: true })).toMatchObject({
          archived: [],
          total: 0,
        });
        const none = yield* s.manage.restore(orchestrator, { prefix: "old" }).pipe(Effect.flip);
        expect(none._tag).toBe("SharedRefused");
        const gone = yield* s.manage.restore(orchestrator, { path: "old/a.md" }).pipe(Effect.flip);
        expect(gone._tag).toBe("SharedRefused");
        expect(yield* promised(() => exists(join(s.root, "old/a.md")))).toBe(false);
      }),
    );
  });

  it("is restored from the trash's copy even when the store has no room for it", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore({ every: "1 hour", storeBytes: 24 });
        yield* promised(() => put(s.root, "gone.md", "ten bytes!"));
        yield* s.manage.remove(orchestrator, { paths: ["gone.md"] });
        // A current file then takes the store's room, which drops the deleted file's body for
        // it: what the store holds is all current, so nothing more can make room.
        yield* promised(() => put(s.root, "live.md", "twenty bytes of live"));
        yield* s.manage.restore(orchestrator, { path: "gone.md" });
        expect(yield* promised(() => readFile(join(s.root, "gone.md"), "utf8"))).toBe("ten bytes!");
        expect(yield* promised(() => holds("twenty bytes of live", bare))).toBe(true);
        expect(yield* promised(() => holds("ten bytes!", bare))).toBe(false);
      }),
    );
  });
});

describe("what a round is told a tool removed", () => {
  it("names the removed version and the earlier ones the store still holds", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore();
        yield* promised(() => put(s.root, "plan.md", "first"));
        yield* s.logged("plan.md", "first");
        yield* promised(() => put(s.root, "plan.md", "second"));
        yield* s.logged("plan.md", "second");
        yield* promised(() => put(s.root, "plan.md", "third"));
        yield* s.manage.remove(orchestrator, { paths: ["plan.md"] });
        // The store has dropped the first version's body: a copy of it may be the only one.
        yield* promised(() => rm(join(objects(bare), sha("first"))));
        yield* s.log.dropped(WS, [sha("first")]);
        expect(yield* s.log.tombstones(WS)).toEqual(
          new Map([["plan.md", { removed: sha("third"), earlier: [sha("second")] }]]),
        );
      }),
    );
  });
});

/** Whether the file system keeps a name's two Unicode forms as two files; macOS's takes them as one. */
const keepsUnicodeFormsApart = (() => {
  const probe = mkdtempSync(join(tmpdir(), "gram-forms-"));
  try {
    writeFileSync(join(probe, "caf\u00e9"), "");
    try {
      writeFileSync(join(probe, "cafe\u0301"), "", { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

// Where the two forms are one file there is one path to take, and nothing to skip.
describe.runIf(keepsUnicodeFormsApart)(
  "a batch over names that differ only in their Unicode form",
  () => {
    it("takes each once and goes on past the right one", async () => {
      await run(
        Effect.gen(function* () {
          const s = yield* bareStore({ every: "1 hour" });
          const composed = "old/caf\u00e9.md";
          const decomposed = "old/cafe\u0301.md";
          yield* promised(() => put(s.root, composed, "composed"));
          yield* promised(() => put(s.root, decomposed, "decomposed"));
          yield* promised(() => put(s.root, "old/z.md", "z"));
          // Going on past the first of the two must still take the second.
          const [first, second] = [composed, decomposed].toSorted();
          const answer = yield* s.manage.archive(orchestrator, { prefix: "old", after: first! });
          expect(answer).toMatchObject({ archived: 2 });
          expect((answer as { paths: string[] }).paths).toEqual([
            `<shared>/${second}`,
            "<shared>/old/z.md",
          ]);
          expect(yield* promised(() => readdir(join(s.root, "old")))).toEqual([
            first!.slice("old/".length),
          ]);
        }),
      );
    });
  },
);

describe("a tool's answer", () => {
  it("takes at most the listing's bytes as UTF-8 JSON, however long and wide the names", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp({ every: "1 hour" });
        const wide = "字".repeat(80);
        const name = (i: number) => `${wide}/${wide}/${wide}-${i}.md`;
        const count = 60;
        yield* promised(async () => {
          for (let i = 0; i < count; i++) await put(s.own, name(i), `${i}`);
        });
        const paths = [
          ...Array.from({ length: count }, (_, i) => name(i)),
          ...Array.from({ length: count }, (_, i) => `${wide}/never/${wide}-${i}.md`),
        ];
        const removed = (yield* s.call("shared_rm", ORCHESTRATOR, { paths })) as {
          deleted: number;
          unnamed?: Record<string, number>;
        };
        expect(removed.deleted).toBe(count);
        expect(removed.unnamed).toBeDefined();
        expect(Buffer.byteLength(JSON.stringify(removed), "utf8")).toBeLessThanOrEqual(
          SHARED_LIST_BYTES_MAX,
        );
        const restored = yield* s.call("shared_restore", ORCHESTRATOR, { path: name(0) });
        expect(Buffer.byteLength(JSON.stringify(restored), "utf8")).toBeLessThanOrEqual(
          SHARED_LIST_BYTES_MAX,
        );
      }),
    );
  }, 30_000);

  it("pages what is archived within the same bytes, every file once", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp({ every: "1 hour" });
        const long = "é".repeat(100);
        const count = 300;
        yield* promised(async () => {
          for (let i = 0; i < count; i++) await put(s.own, `old/${long}-${i}.md`, `${i}`);
        });
        yield* s.call("shared_archive", ORCHESTRATOR, { prefix: "old" });
        const seen = new Set<string>();
        let offset: number | undefined = 0;
        while (offset !== undefined) {
          const answer = (yield* s.call("shared_ls", ORCHESTRATOR, {
            archived: true,
            limit: 500,
            offset,
          })) as { archived: ReadonlyArray<{ path: string }>; next?: number };
          expect(Buffer.byteLength(JSON.stringify(answer), "utf8")).toBeLessThanOrEqual(
            SHARED_LIST_BYTES_MAX,
          );
          for (const file of answer.archived) seen.add(file.path);
          offset = answer.next;
        }
        expect(seen.size).toBe(count);
      }),
    );
  }, 30_000);
});

describe("the store's sweeps and a tool's call", () => {
  it("drop nothing a call has kept before the call ends", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore({ every: "1 hour", storeBytes: 12 });
        // The store has room for one of the two: the other is logged with no body kept.
        yield* promised(() => put(s.root, "old/a.md", "ten bytes a"));
        yield* promised(() => put(s.root, "old/b.md", "ten bytes b"));
        const answer = yield* s.manage.archive(orchestrator, { prefix: "old" });
        expect(answer).toMatchObject({ archived: 1, skipped: [{}] });
        const archived = (yield* s.manage.ls(orchestrator, { archived: true })) as {
          archived: ReadonlyArray<{ path: string }>;
        };
        expect(archived.archived).toMatchObject([{ path: "<shared>/old/a.md" }]);
        expect(yield* promised(() => readdir(join(s.root, "old")))).toEqual(["b.md"]);
        expect(yield* promised(() => inStore("ten bytes a", bare))).toBe("ten bytes a");
      }),
    );
  });

  it("drop nothing before the folder is listed after a start, nor what the listing then finds on disk", async () => {
    await run(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const before = yield* bareStore({ every: "30 millis" });
            yield* promised(() => put(before.root, "plan.md", "first"));
            yield* before.logged("plan.md", "first");
            yield* promised(() => put(before.root, "plan.md", "second"));
            yield* before.logged("plan.md", "second");
            yield* eventually(
              promised(() => holds("second", bare)),
              (there) => there,
            );
          }),
        );
        // While the store was stopped the file went back to its first version, which the log
        // still has as an earlier one, old enough to drop.
        yield* promised(() => put(join(dir, "bare", WS), "plan.md", "first"));
        yield* Effect.sleep("20 millis");
        let failing = 4;
        const whileUnlisted: boolean[] = [];
        const after = yield* bareStore({
          every: "30 millis",
          keepFor: "1 millis",
          wrap: (tree) => ({
            ...tree,
            list: Effect.suspend(() => {
              if (failing === 0) return tree.list;
              failing -= 1;
              return promised(() => holds("first", bare)).pipe(
                Effect.tap((there) => Effect.sync(() => whileUnlisted.push(there))),
                Effect.andThen(
                  Effect.fail(
                    new InvalidState({ message: "synthetic: the folder can't be listed" }),
                  ),
                ),
              );
            }),
          }),
        });
        yield* after.logged("plan.md", "first");
        yield* eventually(
          promised(() => holds("second", bare)),
          (there) => !there,
        );
        expect(whileUnlisted).toEqual([true, true, true, true]);
        expect(yield* promised(() => inStore("first", bare))).toBe("first");
        expect(yield* promised(() => holds("second", bare))).toBe(false);
      }),
    );
  });
});

describe("a stop in the middle of a delete", () => {
  it("after the tombstone and before the move leaves the file, which the next listing logs back", async () => {
    await run(
      Effect.gen(function* () {
        const stopped = join(dir, "stopped", WS);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const s = yield* bareStore({ every: "1 hour" });
            yield* promised(() => put(s.root, "notes/a.md", "a"));
            files.move = async (when, op, _from, to) => {
              if (when !== "before" || op !== "rename" || !intoHeld(to)) return;
              files.move = undefined;
              await cp(s.root, stopped, { recursive: true });
            };
            expect(yield* s.manage.remove(orchestrator, { paths: ["notes/a.md"] })).toMatchObject({
              deleted: 1,
            });
            expect(yield* s.latest("notes/a.md")).toMatchObject({ cause: "rm" });
          }),
        );
        expect(files.move).toBeUndefined();
        // The folder as it was at the stop, with the log as the stop left it: the tombstone last.
        const again = yield* bareStore({ name: "stopped", every: "30 millis" });
        yield* again.logged("notes/a.md", "a");
        expect(yield* promised(() => readFile(join(again.root, "notes/a.md"), "utf8"))).toBe("a");
        expect(yield* promised(() => inStore("a", bare))).toBe("a");
      }),
    );
  });
});
