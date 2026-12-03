import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  truncate,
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
import { SHARED_LIST_BYTES_MAX } from "./manage.ts";
import { tidyNotice } from "./tidy.ts";
import { makeSharedFolders } from "./shared-folders.ts";
import { sharedLog, type SharedVersion } from "./shared-log.ts";
import { SHARED_STORE_DIR } from "./shared-store.ts";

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
  dir = await mkdtemp(join(tmpdir(), "gram-shared-manage-"));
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

const put = async (root: string, path: string, text: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};

/** The folders with a log, the worker on `REMOTE`, the orchestrator on the control plane. */
const setUp = (options: { every?: Duration.Input; maxBytes?: number; opened?: boolean } = {}) =>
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
    const own = join(dir, "data", "shared", WS);
    if (options.opened !== false) {
      yield* f.folderOf(WS);
      yield* f.forSession(worker);
    }
    const there = join(dir, "host", WS);
    const log = sharedLog(sql);
    const inStep = Effect.gen(function* () {
      yield* (yield* f.placesOf(worker))!.inStep;
    });
    const latest = (path: string) =>
      log.latest(WS).pipe(Effect.map((all): SharedVersion | undefined => all.get(path)));
    /** Waits for the log's latest entry for `path` to hold `text`. */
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
    return { f, own, there, log, sql, inStep, latest, logged, call };
  });

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

const objects = () => join(dir, "data", SHARED_STORE_DIR, WS, "objects");

const files = (answer: unknown) =>
  (answer as { files: ReadonlyArray<{ path: string; size: number }> }).files.map((file) => [
    file.path,
    file.size,
  ]);

describe("shared_ls", () => {
  it("answers from the log, changing nothing, and says when the folder was last listed into it", async () => {
    await run(
      Effect.gen(function* () {
        // One listing at start, and none after: a store at its ceiling, an edit it hasn't seen.
        const s = yield* setUp({ every: "1 hour", maxBytes: 10 });
        yield* promised(() => put(s.own, "small.md", "s"));
        const before = Date.now();
        yield* promised(() => put(s.own, "unlogged.md", "u".repeat(8)));
        const kept = yield* promised(() => readdir(objects()).catch(() => []));
        const logged = yield* s.log.last(WS);
        const listed = (yield* s.call("shared_ls", ORCHESTRATOR, {})) as {
          files: ReadonlyArray<{ path: string }>;
          listedAt?: string;
        };
        yield* s.call("shared_history", ORCHESTRATOR, { path: "unlogged.md" }).pipe(Effect.ignore);
        expect(listed.files.map((file) => file.path)).not.toContain("<shared>/unlogged.md");
        expect(Date.parse(listed.listedAt!)).toBeLessThan(before);
        expect(yield* promised(() => readdir(objects()).catch(() => []))).toEqual(kept);
        expect(yield* s.log.last(WS)).toBe(logged);
      }),
    );
  });

  it("agrees with the folder once the store's listing has logged what changed outside the sync", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        yield* promised(() => put(s.own, "big.bin", "x".repeat(4000)));
        yield* promised(() => put(s.own, "small.md", "s"));
        yield* s.logged("small.md", "s");
        yield* s.logged("big.bin", "x".repeat(4000));
        const listed = (yield* s.call("shared_ls", ORCHESTRATOR, { sort: "size" })) as {
          files: ReadonlyArray<{ path: string; size: number; writer?: string; here: boolean }>;
        };
        expect(listed.files.map((file) => [file.path, file.size])).toEqual([
          ["<shared>/big.bin", 4000],
          ["<shared>/small.md", 1],
        ]);
        expect(listed.files[0]!.writer).toContain(ORCHESTRATOR);
        const mine = (yield* s.call("shared_ls", WORKER, {})) as {
          files: ReadonlyArray<{ here: boolean }>;
        };
        // The worker's machine hasn't had a round since: the files aren't there yet.
        expect(mine.files.map((file) => file.here)).toEqual([false, false]);

        // A delete by hand, and a crash that logged a version the disk never got.
        yield* promised(() => rm(join(s.own, "big.bin")));
        yield* s.log.append(WS, {
          path: "small.md",
          sha256: sha("never written"),
          size: 13,
          at: Date.now(),
          hostId: undefined,
          threadId: undefined,
          conflict: false,
          refused: false,
          kept: false,
        });
        const again = yield* eventually(
          s.call("shared_ls", WORKER, {}),
          (answer) => JSON.stringify(files(answer)) === JSON.stringify([["<shared>/small.md", 1]]),
        );
        expect(files(again)).toEqual([["<shared>/small.md", 1]]);
      }),
    );
  });

  it("says when the folder's last listing failed, so the log may be behind it", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        yield* promised(() => put(s.own, "locked/a.md", "a"));
        yield* s.logged("locked/a.md", "a");
        yield* promised(() => chmod(join(s.own, "locked"), 0o000));
        const answer = yield* eventually(
          s.call("shared_ls", ORCHESTRATOR, {}),
          (listed) => (listed as { incomplete?: string }).incomplete !== undefined,
        ).pipe(Effect.ensuring(promised(() => chmod(join(s.own, "locked"), 0o700))));
        expect((answer as { incomplete?: string }).incomplete).toBeDefined();
      }),
    );
  });

  it("sorts by last read through a tool, never-read first", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        yield* promised(async () => {
          await put(s.own, "a.md", "a");
          await put(s.own, "b.md", "b");
        });
        yield* s.logged("b.md", "b");
        yield* s.f.manage.noteRead(worker, "a.md");
        const listed = (yield* s.call("shared_ls", ORCHESTRATOR, { sort: "read" })) as {
          files: ReadonlyArray<{ path: string; lastRead?: string }>;
        };
        expect(listed.files.map((file) => file.path)).toEqual(["<shared>/b.md", "<shared>/a.md"]);
        expect(listed.files[1]!.lastRead).toBeDefined();
      }),
    );
  });
});

describe("shared_history", () => {
  it("lists a path's versions newest first, saying which bodies the store keeps", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        for (const text of ["one", "two", "three"]) {
          yield* promised(() => put(s.own, "notes.md", text));
          yield* s.logged("notes.md", text);
        }
        yield* promised(() => rm(join(objects(), sha("one"))));
        const history = (yield* s.call("shared_history", WORKER, {
          path: "<shared>/notes.md",
        })) as {
          entries: number;
          versions: ReadonlyArray<{ change: string; current?: true; bodyKept?: boolean }>;
        };
        expect(history.entries).toBe(3);
        expect(history.versions.map((v) => [v.change, v.current, v.bodyKept])).toEqual([
          ["written", true, undefined],
          ["written", undefined, true],
          ["written", undefined, false],
        ]);
      }),
    );
  });
});

describe("an edit the store's listing can't see", () => {
  it("is named in both tools' answers, which never read a file's bytes to answer", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        const file = join(s.own, "plan.md");
        yield* promised(async () => {
          await writeFile(file, "aaaa");
          await utimes(file, 1_700_000_000, 1_700_000_000);
        });
        yield* s.logged("plan.md", "aaaa");
        // Same size, same time: only the bytes differ.
        yield* promised(async () => {
          await writeFile(file, "bbbb");
          await utimes(file, 1_700_000_000, 1_700_000_000);
        });
        for (const [name, input] of [
          ["shared_ls", {}],
          ["shared_history", { path: "plan.md" }],
        ] as const) {
          const answer = (yield* s.call(name, ORCHESTRATOR, input)) as Record<string, unknown>;
          expect(answer["seen"], name).toBeDefined();
          expect(answer["onDisk"], name).toBeUndefined();
        }
      }),
    );
  });
});

describe("what the review of #1202 found", () => {
  it("1. a read makes no folder, on the control plane or the caller's machine, and starts nothing", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp({ opened: false });
        for (const [name, caller] of [
          ["shared_ls", ORCHESTRATOR],
          ["shared_ls", WORKER],
          ["shared_history", WORKER],
        ] as const) {
          const answer = yield* s
            .call(name, caller, name === "shared_ls" ? {} : { path: "a.md" })
            .pipe(Effect.flip);
          expect(answer).toMatchObject({ _tag: "AppToolError" });
        }
        expect(yield* promised(() => exists(join(dir, "data", "shared")))).toBe(false);
        expect(yield* promised(() => exists(join(dir, "data", SHARED_STORE_DIR)))).toBe(false);
        expect(yield* promised(() => exists(join(dir, "host")))).toBe(false);
      }),
    );
  });

  it("2. shared_history answers without reading the file, however large", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        const file = join(s.own, "huge.bin");
        yield* promised(() => writeFile(file, "small at first"));
        yield* s.logged("huge.bin", "small at first");
        // Sparse, so no disk is used: the sync holds it back, and hashing it takes seconds.
        yield* promised(() => truncate(file, 8 * 2 ** 30));
        const started = Date.now();
        yield* s.call("shared_history", ORCHESTRATOR, { path: "huge.bin" });
        expect(Date.now() - started).toBeLessThan(2_000);
      }),
    );
  }, 30_000);

  it("3. never calls a listing complete that left a file out", async () => {
    await run(
      Effect.gen(function* () {
        const own = join(dir, "data", "shared", WS);
        yield* promised(async () => {
          await put(own, "readable.md", "r");
          await put(own, "unreadable.md", "u");
          await chmod(join(own, "unreadable.md"), 0o000);
        });
        const s = yield* setUp();
        const answer = (yield* eventually(
          s.call("shared_ls", ORCHESTRATOR, {}),
          (listed) => (listed as { listedAt?: string }).listedAt !== undefined,
        ).pipe(Effect.ensuring(promised(() => chmod(join(own, "unreadable.md"), 0o600))))) as {
          incomplete?: string;
        };
        expect(answer.incomplete).toBeDefined();
      }),
    );
  });

  it("5. never calls a listing complete while a logged file is held back from it", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        const file = join(s.own, "grows.bin");
        yield* promised(() => writeFile(file, "small at first"));
        yield* s.logged("grows.bin", "small at first");
        // Past the sharing limit, so the listing holds it back and its log entry goes stale.
        yield* promised(() => truncate(file, 65 * 2 ** 20));
        const answer = (yield* eventually(
          s.call("shared_ls", ORCHESTRATOR, {}),
          (listed) => (listed as { incomplete?: string }).incomplete !== undefined,
          3_000,
        )) as { incomplete?: string };
        expect(answer.incomplete).toBeDefined();
      }),
    );
  });

  it("4. keeps every answer within its bytes, ids of any length notwithstanding", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        yield* promised(() => put(s.own, "ids.md", "x"));
        yield* s.logged("ids.md", "x");
        yield* s.log.append(WS, {
          path: "ids.md",
          sha256: sha("x"),
          size: 1,
          at: Date.now(),
          hostId: HostId.make("h".repeat(60_000)),
          threadId: ThreadId.make("t".repeat(60_000)),
          conflict: false,
          refused: false,
          kept: false,
        });
        for (const [name, input] of [
          ["shared_ls", {}],
          ["shared_history", { path: "ids.md" }],
        ] as const) {
          const answer = yield* s.call(name, ORCHESTRATOR, input);
          expect(Buffer.byteLength(JSON.stringify(answer), "utf8"), name).toBeLessThanOrEqual(
            SHARED_LIST_BYTES_MAX,
          );
        }
      }),
    );
  });
});

describe("the read-only tools' answers", () => {
  it("come in pages of at most their byte budget, whole answers in UTF-8, listing everything once", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        const wide = "日".repeat(80);
        const count = 300;
        yield* promised(async () => {
          for (let i = 0; i < count; i++) await put(s.own, `pages/${wide}-${i}.md`, `${i}`);
        });
        yield* eventually(s.log.latest(WS), (latest) => latest.size >= count, 15_000);
        const pagesOf = (name: string, input: Record<string, unknown>, rows: string) =>
          Effect.gen(function* () {
            const seen: unknown[] = [];
            let offset: number | undefined = 0;
            let pages = 0;
            while (offset !== undefined) {
              const answer = (yield* s.call(name, ORCHESTRATOR, {
                ...input,
                limit: 500,
                offset,
              })) as Record<string, unknown> & { next?: number };
              expect(Buffer.byteLength(JSON.stringify(answer), "utf8")).toBeLessThanOrEqual(
                SHARED_LIST_BYTES_MAX,
              );
              seen.push(...(answer[rows] as ReadonlyArray<unknown>));
              offset = answer.next;
              pages += 1;
            }
            return { seen, pages };
          });
        const listed = yield* pagesOf("shared_ls", {}, "files");
        expect(listed.pages).toBeGreaterThan(1);
        expect(new Set(listed.seen.map((file) => (file as { path: string }).path)).size).toBe(
          count,
        );
        const path = `pages/${wide}-0.md`;
        // Many versions, the last the one on disk, so the store's listing logs nothing more.
        for (let i = 0; i <= 1000; i++)
          yield* s.log.append(WS, {
            path,
            sha256: i === 1000 ? sha("0") : sha(`v${i}`),
            size: 1,
            at: Date.now(),
            hostId: undefined,
            threadId: undefined,
            conflict: false,
            refused: false,
            kept: false,
          });
        const history = yield* pagesOf("shared_history", { path }, "versions");
        expect(history.pages).toBeGreaterThan(1);
        const versions = (yield* s.log.history(WS, path)).length;
        expect(versions).toBeGreaterThan(1000);
        expect(new Set(history.seen.map((row) => (row as { version: number }).version)).size).toBe(
          versions,
        );
      }),
    );
  }, 30_000);

  it("refuse what their inputs don't name, a traversal however spelled, and echo no absolute path", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp();
        for (const [name, input] of [
          ["shared_ls", { prefix: "", everything: true }],
          ["shared_history", { path: "a.md", force: true }],
          ["shared_history", { path: `${s.own}/notes/../../outside.md` }],
          ["shared_history", { path: "<shared>/../outside.md" }],
          ["shared_history", { path: "/etc/hosts" }],
          ["shared_history", { path: "x".repeat(5_000) }],
        ] as const) {
          const refused = yield* s.call(name, ORCHESTRATOR, input).pipe(Effect.flip);
          expect(refused, `${name} ${JSON.stringify(input).slice(0, 80)}`).toMatchObject({
            _tag: "AppToolError",
          });
          expect(refused.message.length).toBeLessThan(1_000);
          expect(refused.message).not.toContain("/etc/hosts");
          expect(refused.message).not.toContain(s.own);
        }
      }),
    );
  });
});

const entry = (path: string, size: number, at: number): SharedVersion => ({
  seq: 1,
  path,
  sha256: sha(path),
  size,
  at,
  hostId: undefined,
  threadId: undefined,
  conflict: false,
  refused: false,
  kept: true,
});

describe("the tidy line", () => {
  const DAY = 24 * 3600 * 1000;
  const now = 400 * DAY;

  it("comes only past half a copy's limit, once a week, suggesting the largest idle folder", () => {
    const small = new Map([["a.md", entry("a.md", 10, now)]]);
    expect(tidyNotice(WS, small, new Map(), now)).toBeUndefined();
    const big = new Map([
      ["frames/1.png", entry("frames/1.png", 900 * 2 ** 20, now - 20 * DAY)],
      ["runs/1.log", entry("runs/1.log", 400 * 2 ** 20, now - 30 * DAY)],
      ["notes/a.md", entry("notes/a.md", 1, now)],
    ]);
    const reads = new Map([["frames/1.png", now - DAY]]);
    const tidy = tidyNotice(WS, big, reads, now)!;
    expect(tidy.notice.kind).toBe("tidy");
    // Read yesterday, frames/ isn't idle: runs/ is the one to archive.
    expect(tidy.suggest).toBe("runs");
    expect(tidyNotice(WS, big, reads, now + DAY)!.state).toBe(tidy.state);
    expect(tidyNotice(WS, big, reads, now + 8 * DAY)!.state).not.toBe(tidy.state);
  });
});
