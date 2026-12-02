import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharedManageTools } from "../app-tools/file-tools.ts";
import { bindAppTools } from "../app-tools/registry.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { migrations, migratorOptions } from "../persistence/migrations.ts";
import { SqlClient } from "../platform/unstable.ts";
import { sharedOnHost } from "./host-shared.ts";
import { SHARED_LIST_CHARS_MAX } from "./manage.ts";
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
const setUp = (options: { every?: Duration.Input } = {}) =>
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

const objects = () => join(dir, "data", SHARED_STORE_DIR, WS, "objects");

describe("shared_ls", () => {
  it("lists from the log, after bringing it in step with a folder changed outside the sync", async () => {
    await run(
      Effect.gen(function* () {
        // No listing between calls: only the tool's own can bring the log in step.
        const s = yield* setUp({ every: "1 hour" });
        yield* promised(() => put(s.own, "big.bin", "x".repeat(4000)));
        yield* promised(() => put(s.own, "small.md", "s"));
        const listed = (yield* s.call("shared_ls", ORCHESTRATOR, { sort: "size" })) as {
          files: ReadonlyArray<{ path: string; size: number; writer?: string; here: boolean }>;
        };
        expect(listed.files.map((file) => [file.path, file.size])).toEqual([
          ["<shared>/big.bin", 4000],
          ["<shared>/small.md", 1],
        ]);
        expect(listed.files[0]!.writer).toContain(ORCHESTRATOR);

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
        const again = (yield* s.call("shared_ls", WORKER, {})) as {
          files: ReadonlyArray<{ path: string; size: number; here: boolean }>;
        };
        expect(again.files.map((file) => [file.path, file.size])).toEqual([
          ["<shared>/small.md", 1],
        ]);
        expect((yield* s.latest("big.bin"))?.sha256).toBeUndefined();
        expect((yield* s.latest("small.md"))?.sha256).toBe(sha("s"));
        // The worker's machine hasn't had a round since: the file isn't there yet.
        expect(again.files[0]!.here).toBe(false);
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

describe("the read-only tools' answers", () => {
  it("come in pages of bounded size that together list everything once", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* setUp({ every: "1 hour" });
        const long = "n".repeat(200);
        const count = 300;
        yield* promised(async () => {
          for (let i = 0; i < count; i++) await put(s.own, `pages/${long}-${i}.md`, `${i}`);
        });
        const seen = new Set<string>();
        let offset: number | undefined = 0;
        let pages = 0;
        while (offset !== undefined) {
          const answer = (yield* s.call("shared_ls", ORCHESTRATOR, {
            limit: 500,
            offset,
          })) as { files: ReadonlyArray<{ path: string }>; next?: number };
          expect(JSON.stringify(answer.files).length).toBeLessThanOrEqual(SHARED_LIST_CHARS_MAX);
          for (const file of answer.files) seen.add(file.path);
          offset = answer.next;
          pages += 1;
        }
        expect(pages).toBeGreaterThan(1);
        expect(seen.size).toBe(count);
      }),
    );
  });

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
