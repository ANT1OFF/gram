import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharedManageTools } from "../app-tools/file-tools.ts";
import { bindAppTools } from "../app-tools/registry.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { migrations, migratorOptions } from "../persistence/migrations.ts";
import { SqlClient } from "../platform/unstable.ts";
import { sharedOnHost } from "./host-shared.ts";
import { SHARED_LIST_BYTES_MAX, sharedManage } from "./manage.ts";
import { makeSharedFolders } from "./shared-folders.ts";
import { sharedLog, type SharedVersion } from "./shared-log.ts";
import { makeSharedStore, SHARED_STORE_DIR } from "./shared-store.ts";
import type { SharedStore } from "./store-contract.ts";
import { planRound, SHARED_DELETE_FREE } from "./sync.ts";
import { sharedTree, type SharedTree } from "./tree.ts";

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
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const database = SqliteMigrator.layer(migratorOptions(migrations)).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
);

const run = <A>(effect: Effect.Effect<A, unknown, SqlClient.SqlClient | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(database)));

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
        sql,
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
    return { f, own, there, log, inStep, latest, logged, call };
  });

const objects = (data = "data") => join(dir, data, SHARED_STORE_DIR, WS, "objects");
const inStore = (text: string, data = "data") => exists(join(objects(data), sha(text)));

/**
 * One store on a control-plane folder of `folderBytes`, without machines: `wrap` sees the tree's
 * calls a tool makes, as a writer racing it or a stop between two steps would.
 */
const bareStore = (
  wrap: (tree: SharedTree, log: ReturnType<typeof sharedLog>) => SharedTree = (tree) => tree,
  sizes: { readonly folderBytes?: number; readonly storeBytes?: number } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO workspaces (id, created_at, data) VALUES (${WS}, 1, '{}')`;
    const root = join(dir, "bare", WS);
    let store: SharedStore | undefined;
    const tree = sharedTree(root, sizes.folderBytes, {
      setAside: (absolute, size) =>
        store?.setAside(WS, absolute, size) ?? Promise.resolve(undefined),
      trashed: (absolute, kept) => store?.trashed(absolute, kept),
    });
    yield* tree.open;
    store = yield* makeSharedStore(join(dir, "bare-data"), {
      sql,
      threads: Effect.succeed(threads),
      trouble: () => Effect.void,
      every: "30 millis",
      ...(sizes.storeBytes === undefined ? {} : { maxBytes: sizes.storeBytes }),
    });
    const log = sharedLog(sql);
    yield* store.watch(WS, wrap(tree, log));
    const manage = sharedManage({
      store,
      log,
      folderOf: () => Effect.succeed(root),
      rounds: new Map(),
      threads: Effect.succeed(threads),
    });
    const logged = (path: string, text: string) =>
      eventually(
        log.latest(WS).pipe(Effect.map((all) => all.get(path))),
        (latest) => latest?.sha256 === sha(text),
      );
    return { root, log, manage, logged, tree };
  });

const listed = (entries: ReadonlyArray<{ path: string; sha256: string }>) => ({
  entries: entries.map((entry) => ({ ...entry, size: 1, mtimeMs: 1 })),
  held: [],
  complete: true,
});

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
        expect(yield* promised(() => inStore("the plan"))).toBe(true);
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
        expect(yield* promised(() => inStore("newest, unlogged"))).toBe(true);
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
        let swapped = false;
        const wrapped = yield* bareStore((tree) => ({
          ...tree,
          remove: (path, ifMatch, careful) =>
            Effect.gen(function* () {
              if (!swapped) {
                swapped = true;
                yield* promised(async () => {
                  await rename(join(tree.root, "notes"), join(dir, "moved-notes"));
                  await symlink(outside, join(tree.root, "notes"));
                });
              }
              return yield* tree.remove(path, ifMatch, careful);
            }),
        }));
        yield* promised(() => put(wrapped.root, "notes/a.md", "a"));
        yield* wrapped.logged("notes/a.md", "a");
        const answer = yield* wrapped.manage.remove(orchestrator, { paths: ["notes/a.md"] });
        expect(answer).toMatchObject({ deleted: 0, skipped: [{ path: "<shared>/notes/a.md" }] });
        expect(yield* promised(() => readFile(join(outside, "a.md"), "utf8"))).toBe("a");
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

describe("what round 2 of the review found", () => {
  it("1. keeps every body the log claims and the racing bytes, a store at its ceiling notwithstanding", async () => {
    await run(
      Effect.gen(function* () {
        let racing = false;
        const target = "t".repeat(20);
        const s = yield* bareStore(
          (tree) => ({
            ...tree,
            write: (write, careful) =>
              Effect.gen(function* () {
                if (racing) {
                  racing = false;
                  // A writer between the restore's check and its write: same size and time.
                  const file = join(tree.root, write.path);
                  yield* promised(async () => {
                    await writeFile(file, "bbbb");
                    await utimes(file, 1_700_000_000, 1_700_000_000);
                  });
                }
                return yield* tree.write(write, careful);
              }),
          }),
          { storeBytes: 25 },
        );
        const file = join(s.root, "plan.md");
        yield* promised(() => writeFile(file, target));
        yield* s.logged("plan.md", target);
        const first = (yield* s.log.history(WS, "plan.md"))[0]!.seq;
        yield* promised(async () => {
          await writeFile(file, "aaaa");
          await utimes(file, 1_700_000_000, 1_700_000_000);
        });
        yield* s.logged("plan.md", "aaaa");
        racing = true;
        yield* s.manage
          .restore(orchestrator, { path: "plan.md", version: first })
          .pipe(Effect.ignore);
        const where = [
          ...(yield* promised(() => textsUnder(s.root))),
          ...(yield* promised(() => textsUnder(objects("bare-data")))),
        ];
        expect(where).toContain("bbbb");
        for (const version of (yield* s.log.latest(WS)).values())
          if (version.kept && version.sha256 !== undefined)
            expect(yield* promised(() => exists(join(objects("bare-data"), version.sha256!)))).toBe(
              true,
            );
      }),
    );
  });

  it("2. never reads a file the trash holds through a folder swapped for a link", async () => {
    await run(
      Effect.gen(function* () {
        const outside = join(dir, "outside");
        const s = yield* bareStore((tree) => ({
          ...tree,
          remove: (path, ifMatch, careful) =>
            Effect.gen(function* () {
              const done = yield* tree.remove(path, ifMatch, careful);
              yield* promised(async () => {
                const trash = join(tree.root, ".gram-trash");
                for (const bin of await readdir(trash)) {
                  await put(join(outside, bin), path, "a secret");
                  await rename(join(trash, bin), join(dir, `moved-${bin}`));
                  await symlink(join(outside, bin), join(trash, bin));
                }
              });
              return done;
            }),
        }));
        yield* promised(() => put(s.root, "notes/a.md", "a"));
        yield* s.logged("notes/a.md", "a");
        yield* s.manage.remove(orchestrator, { paths: ["notes/a.md"] });
        expect(yield* promised(() => inStore("a secret", "bare-data"))).toBe(false);
        const hashes = (yield* s.log.history(WS, "notes/a.md")).map((entry) => entry.sha256);
        expect(hashes).not.toContain(sha("a secret"));
      }),
    );
  });

  it("3. logs a restore before its file is written, so a stop between leaves nothing to sweep", async () => {
    await run(
      Effect.gen(function* () {
        const seen: Array<SharedVersion | undefined> = [];
        const s = yield* bareStore((tree, log) => ({
          ...tree,
          write: (write, careful) =>
            log.latest(WS).pipe(
              Effect.orDie,
              Effect.tap((latest) => Effect.sync(() => seen.push(latest.get(write.path)))),
              Effect.andThen(tree.write(write, careful)),
            ),
        }));
        yield* promised(() => put(s.root, "plan.md", "first"));
        yield* s.logged("plan.md", "first");
        const first = (yield* s.log.history(WS, "plan.md"))[0]!.seq;
        yield* promised(() => put(s.root, "plan.md", "second"));
        yield* s.logged("plan.md", "second");
        yield* s.manage.restore(orchestrator, { path: "plan.md", version: first });
        expect(seen.at(-1)).toMatchObject({ sha256: sha("first"), cause: "restore" });
      }),
    );
  });

  it("4. deletes from a machine only the version a tool removed, and defers when it can't tell", () => {
    const none = listed([]);
    const editedBack = listed([{ path: "plan.md", sha256: "A" }]);
    // The two agreed on B, the machine went back to A, and an archive removed B: an edit, kept.
    const plan = planRound(
      none,
      editedBack,
      { files: { "plan.md": "B" } },
      new Map([["plan.md", "B"]]),
    );
    expect(plan.steps).toMatchObject([{ kind: "copy", from: "host" }]);
    // A machine with no record, holding an older version than the one removed: an edit, kept.
    expect(
      planRound(none, editedBack, { files: {} }, new Map([["plan.md", "B"]])).steps,
    ).toMatchObject([{ kind: "copy", from: "host" }]);
    // The tombstones couldn't be read: nothing the two never agreed on goes up this round.
    expect(planRound(none, editedBack, { files: {} }, "unknown").steps).toEqual([]);
  });

  it("5. lets no worker delete or archive, not even what the log puts down to it", async () => {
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

  it("6a. never empties the trash to make a restore fit", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* bareStore(undefined, { folderBytes: 100 });
        yield* promised(() => put(s.root, "big.md", "b".repeat(60)));
        yield* s.logged("big.md", "b".repeat(60));
        const big = (yield* s.log.history(WS, "big.md"))[0]!.seq;
        yield* promised(() => put(s.root, "big.md", "small"));
        yield* s.logged("big.md", "small");
        yield* promised(() => put(s.root, "other.md", "o".repeat(50)));
        yield* s.logged("other.md", "o".repeat(50));
        yield* s.tree.remove("other.md", sha("o".repeat(50)));
        yield* s.manage.restore(orchestrator, { path: "big.md", version: big }).pipe(Effect.ignore);
        expect(yield* promised(() => textsUnder(join(s.root, ".gram-trash")))).toContain(
          "o".repeat(50),
        );
      }),
    );
  });

  it("6b. restores from the trash what the store had to drop", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        yield* promised(() => put(s.own, "old.md", "evicted"));
        yield* s.logged("old.md", "evicted");
        yield* s.call("shared_rm", ORCHESTRATOR, { paths: ["old.md"] });
        yield* promised(() => rm(join(objects(), sha("evicted"))));
        yield* s.call("shared_restore", ORCHESTRATOR, { path: "old.md" });
        expect(yield* promised(() => readFile(join(s.own, "old.md"), "utf8"))).toBe("evicted");
      }),
    );
  });

  it("7. pages what is archived within the same budget as the live listing", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp({ every: "1 hour" });
        const long = "n".repeat(200);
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
