import { SqliteMigrator } from "@effect/sql-sqlite-node";
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import { HostRpcs } from "@gram/contracts/host";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { createHash } from "node:crypto";
import { appendFileSync, constants } from "node:fs";
import {
  open,
  chmod,
  truncate,
  copyFile,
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
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkerHost } from "../host/worker-host.ts";
import { migrations, migratorOptions } from "../persistence/migrations.ts";
import { SqlClient } from "../platform/unstable.ts";
import { type HostShared, sharedOnHost } from "./host-shared.ts";
import { makeSharedFolders, type SharedNotice } from "./shared-folders.ts";
import { sharedLog, type SharedVersion } from "./shared-log.ts";
import { SHARED_STORE_DIR } from "./shared-store.ts";
import { holdThreadLookup } from "./test-thread-lookup.ts";
import { storeBodies } from "./store-bodies.ts";
import { copyBounded, sharedTree } from "./tree.ts";

let dir: string;
const REMOTE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");
const WORKER = ThreadId.make("t-1");

const threadOn = (hostId: HostId | undefined): Thread =>
  ({
    id: WORKER,
    workspaceId: WS,
    checkout: { path: "/work", ...(hostId === undefined ? {} : { hostId }) },
  }) as unknown as Thread;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-store-"));
});
/** A sync round still writing as a test ends makes one pass of a recursive delete fail. */
const RACING_DELETE = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const;

afterEach(() => rm(dir, RACING_DELETE));

const database = SqliteMigrator.layer(migratorOptions(migrations)).pipe(
  Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })),
);

const run = <A>(effect: Effect.Effect<A, unknown, SqlClient.SqlClient | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect).pipe(Effect.provide(database)));

const checked = (schema: Schema.Top, value: unknown): Effect.Effect<unknown, unknown> =>
  Schema.encodeUnknownEffect(schema)(value) as Effect.Effect<unknown, unknown>;

/** `call`, refused as the host connection refuses a request or an answer its contract doesn't take. */
const overTheWire = <A>(tag: string, payload: unknown, call: Effect.Effect<A, unknown>) => {
  const rpc = HostRpcs.requests.get(tag)!;
  return checked(rpc.payloadSchema, payload).pipe(
    Effect.andThen(call),
    Effect.tap((answer) => checked(rpc.successSchema, answer)),
  );
};

/** A machine's mirrors as the control plane reaches them: through `host.shared.*`'s contract. */
const wired = (
  plain: HostShared,
  slow: { readonly readsAfterFirst?: Duration.Input } = {},
): HostShared => ({
  open: (workspaceId) => overTheWire("host.shared.open", { workspaceId }, plain.open(workspaceId)),
  list: (workspaceId) => overTheWire("host.shared.list", { workspaceId }, plain.list(workspaceId)),
  read: (workspaceId, path, offset, length) => {
    const read = plain.read(workspaceId, path, offset, length);
    return overTheWire(
      "host.shared.read",
      { workspaceId, path, offset, length },
      offset > 0 && slow.readsAfterFirst !== undefined
        ? Effect.sleep(slow.readsAfterFirst).pipe(Effect.andThen(read))
        : read,
    );
  },
  write: (workspaceId, write) =>
    overTheWire("host.shared.write", { workspaceId, ...write }, plain.write(workspaceId, write)),
  remove: (workspaceId, path, ifMatch) =>
    overTheWire(
      "host.shared.remove",
      { workspaceId, path, ifMatch },
      plain.remove(workspaceId, path, ifMatch),
    ),
});

const eventually = <A>(read: Effect.Effect<A, unknown>, done: (a: A) => boolean, within = 8000) =>
  Effect.gen(function* () {
    let last = yield* read;
    for (let waited = 0; !done(last) && waited < within; waited += 25) {
      yield* Effect.sleep("25 millis");
      last = yield* read;
    }
    return last;
  });

/** The folders, keeping versions in the database; the one worker runs on `REMOTE`. */
const folders = (
  options: {
    every?: Duration.Input;
    maxBytes?: number;
    keepFor?: Duration.Input;
    threads?: Effect.Effect<ReadonlyArray<Thread>>;
    readsAfterFirst?: Duration.Input;
    round?: Duration.Input;
    machine?: (shared: HostShared) => HostShared;
  } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO workspaces (id, created_at, data) VALUES (${WS}, 1, '{}')`;
    const plain = wired(sharedOnHost(join(dir, "host")), options);
    const shared = options.machine === undefined ? plain : options.machine(plain);
    const get = (id: HostId) =>
      id === REMOTE
        ? Effect.succeed({ id, shared } as unknown as WorkerHost)
        : Effect.fail(new HostUnavailable({ hostId: id, message: "away" }));
    const f = yield* makeSharedFolders(
      join(dir, "data"),
      { get },
      "1 hour",
      { round: options.round ?? "10 seconds", firstCopy: "10 seconds" },
      { steps: 200, within: "20 seconds" },
      {
        sql,
        threads: options.threads ?? Effect.succeed([threadOn(REMOTE)]),
        every: options.every ?? "30 millis",
        ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
        ...(options.keepFor === undefined ? {} : { keepFor: options.keepFor }),
      },
    );
    const notices: SharedNotice[] = [];
    yield* f.notices.pipe(
      Stream.runForEach((notice) => Effect.sync(() => notices.push(notice))),
      Effect.forkScoped,
    );
    yield* Effect.yieldNow;
    const own = (yield* f.folderOf(WS))!;
    const log = sharedLog(sql);
    const history = (path: string) => log.history(WS, path);
    const inStep = Effect.gen(function* () {
      const places = yield* f.placesOf(threadOn(REMOTE));
      yield* places!.inStep;
    });
    /** `path`'s entries once there are `count`. */
    const entries = (path: string, count: number) =>
      eventually(history(path), (versions) => versions.length >= count);
    /** Waits for the control plane's listing to have logged `path` at `text`. */
    const logged = (path: string, text: string) =>
      eventually(history(path), (versions) => versions.at(-1)?.sha256 === sha(text));
    const storeNotices = () => notices.filter((n) => n.kind === "store");
    return {
      logged,
      entries,
      f,
      own,
      there: join(dir, "host", WS),
      history,
      inStep,
      storeNotices,
      log,
      sql,
    };
  });

const objects = () => join(dir, "data", SHARED_STORE_DIR, WS, "objects");
const kept = (hash: string) =>
  stat(join(objects(), hash)).then(
    (info) => info.isFile(),
    () => false,
  );
const keptText = (hash: string) => readFile(join(objects(), hash), "utf8");
const partials = async () =>
  (await readdir(objects()).catch(() => [])).filter((n) => n.startsWith(".partial-"));

const has = (root: string, path: string) =>
  stat(join(root, path)).then(
    () => true,
    () => false,
  );

const leftInStore = async () => ({
  partials: await partials(),
  staged: await readdir(join(dir, "data", SHARED_STORE_DIR, WS, "staged")).catch(() => []),
});

const shape = (versions: ReadonlyArray<SharedVersion>) =>
  versions.map((v) => [v.sha256, v.hostId, v.conflict, v.kept] as const);

// A scan between chunks of writeFile could legitimately store a smaller
// version. Publish each fixture at its full, over-limit size.
const publish = (path: string, text: string) =>
  Effect.promise(async () => {
    const temporary = join(dir, "incoming");
    await writeFile(temporary, text);
    await rename(temporary, path);
  });

const admitAll = () => true;

const at = (path: string, seconds: number) => utimes(path, seconds, seconds);

describe("the shared store", () => {
  it("keeps what a machine's overwrite and delete replaced, and logs each with the machine and its one thread", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders();
        yield* Effect.promise(() => writeFile(join(s.own, "brief.md"), "one"));
        yield* s.logged("brief.md", "one");
        yield* s.f.forSession(threadOn(REMOTE));
        yield* Effect.promise(async () => {
          await writeFile(join(s.there, "brief.md"), "two");
          await at(join(s.there, "brief.md"), 1_800_000_000);
        });
        yield* s.inStep;
        expect(yield* Effect.promise(() => readFile(join(s.own, "brief.md"), "utf8"))).toBe("two");
        yield* s.entries("brief.md", 2);
        yield* Effect.promise(() => rm(join(s.there, "brief.md")));
        yield* s.inStep;
        const versions = yield* s.entries("brief.md", 3);
        expect(shape(versions)).toEqual([
          [sha("one"), undefined, false, true],
          [sha("two"), REMOTE, false, true],
          [undefined, REMOTE, false, false],
        ]);
        expect(versions.map((v) => v.threadId)).toEqual([undefined, WORKER, WORKER]);
        expect(yield* Effect.promise(() => keptText(sha("one")))).toBe("one");
        expect(yield* Effect.promise(() => keptText(sha("two")))).toBe("two");
      }),
    );
  });

  it("logs what a thread on the control plane writes and deletes, from the next listing", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders();
        const file = join(s.own, "notes", "plan.md");
        yield* Effect.promise(async () => {
          await mkdir(join(s.own, "notes"));
          await writeFile(file, "draft");
        });
        yield* s.entries("notes/plan.md", 1);
        yield* Effect.promise(() => writeFile(file, "final"));
        yield* s.entries("notes/plan.md", 2);
        yield* Effect.promise(() => rm(file));
        const versions = yield* s.entries("notes/plan.md", 3);
        expect(versions.map((v) => v.sha256)).toEqual([sha("draft"), sha("final"), undefined]);
        expect(versions.every((v) => v.hostId === undefined)).toBe(true);
        expect(yield* Effect.promise(() => keptText(sha("draft")))).toBe("draft");
        expect(yield* Effect.promise(() => keptText(sha("final")))).toBe("final");
      }),
    );
  });

  for (const slow of [false, true])
    it(`logs a conflict the machine's later write won, the control plane's loser kept${slow ? ", however slow the store" : ""}`, async () => {
      await run(
        Effect.gen(function* () {
          const store = holdThreadLookup(threadOn(REMOTE));
          const s = yield* folders(slow ? { threads: store.threads } : {});
          yield* Effect.promise(() => writeFile(join(s.own, "verdict.md"), "agreed"));
          yield* s.f.forSession(threadOn(REMOTE));
          yield* s.logged("verdict.md", "agreed");
          if (slow) store.hold();
          yield* Effect.promise(async () => {
            await writeFile(join(s.own, "verdict.md"), "here");
            await at(join(s.own, "verdict.md"), 1_800_000_000);
            await writeFile(join(s.there, "verdict.md"), "there");
            await at(join(s.there, "verdict.md"), 1_800_000_100);
          });
          const started = Date.now();
          yield* s.inStep;
          if (slow) yield* store.release;
          // The round never waits on the store.
          if (slow) expect(Date.now() - started).toBeLessThan(1000);
          expect(yield* Effect.promise(() => readFile(join(s.own, "verdict.md"), "utf8"))).toBe(
            "there",
          );
          const versions = yield* eventually(
            s.history("verdict.md"),
            (all) => all.at(-1)?.sha256 === sha("there"),
          );
          // The loser and the winner, in that order, each marked, and the loser's body kept.
          expect(shape(versions).slice(-2)).toEqual([
            [sha("here"), undefined, true, true],
            [sha("there"), REMOTE, true, true],
          ]);
          expect(yield* Effect.promise(() => keptText(sha("here")))).toBe("here");
        }),
      );
    }, 20_000);

  for (const slow of [false, true])
    it(`logs a conflict the control plane's later write won, the machine's loser kept${slow ? ", however slow the store and the machine" : ""}`, async () => {
      await run(
        Effect.gen(function* () {
          const store = holdThreadLookup(threadOn(REMOTE));
          const s = yield* folders(
            slow ? { threads: store.threads, readsAfterFirst: "300 millis" } : {},
          );
          const large = slow ? "y".repeat(5 * 2 ** 20) : "there";
          yield* Effect.promise(() => writeFile(join(s.own, "verdict.md"), "agreed"));
          yield* s.f.forSession(threadOn(REMOTE));
          yield* s.logged("verdict.md", "agreed");
          if (slow) store.hold();
          yield* Effect.promise(async () => {
            await writeFile(join(s.there, "verdict.md"), large);
            await at(join(s.there, "verdict.md"), 1_800_000_000);
            await writeFile(join(s.own, "verdict.md"), "here");
            await at(join(s.own, "verdict.md"), 1_800_000_100);
          });
          yield* s.inStep;
          if (slow) yield* store.release;
          expect(yield* Effect.promise(() => readFile(join(s.there, "verdict.md"), "utf8"))).toBe(
            "here",
          );
          const versions = yield* s.entries("verdict.md", 4);
          // The earlier write is logged before the later one, so the latest entry is the folder's.
          expect(shape(versions)).toEqual([
            [sha("agreed"), undefined, false, true],
            [sha("here"), undefined, false, true],
            [sha(large), REMOTE, true, true],
            [sha("here"), undefined, true, true],
          ]);
          expect(yield* Effect.promise(() => keptText(sha(large)))).toBe(large);
        }),
      );
    }, 20_000);

  it("marks a machine's refused deletes, whose files it was given back", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders();
        const names = Array.from({ length: 30 }, (_, n) => `frames/f-${n}.txt`);
        yield* Effect.promise(async () => {
          await mkdir(join(s.own, "frames"));
          for (const name of names) await writeFile(join(s.own, name), name);
        });
        yield* s.f.forSession(threadOn(REMOTE));
        yield* Effect.promise(() => rm(join(s.there, "frames"), { recursive: true }));
        yield* s.inStep;
        expect(yield* Effect.promise(() => readFile(join(s.there, names[0]!), "utf8"))).toBe(
          names[0],
        );
        for (const name of names) {
          const versions = yield* eventually(
            s.history(name),
            (all) => all.at(-1)?.refused === true,
          );
          expect(versions.at(-1)).toMatchObject({
            sha256: sha(name),
            hostId: REMOTE,
            refused: true,
            conflict: false,
          });
        }
      }),
    );
  });

  it("syncs a file the store can't keep, logs it as not kept and says so once", async () => {
    await run(
      Effect.gen(function* () {
        yield* Effect.promise(async () => {
          await mkdir(join(dir, "data"), { recursive: true });
          // A file where the store's folder would be: nothing can be kept.
          await writeFile(join(dir, "data", SHARED_STORE_DIR), "in the way");
        });
        const s = yield* folders();
        yield* s.f.forSession(threadOn(REMOTE));
        yield* Effect.promise(() => writeFile(join(s.there, "report.md"), "done"));
        yield* s.inStep;
        expect(yield* Effect.promise(() => readFile(join(s.own, "report.md"), "utf8"))).toBe(
          "done",
        );
        const versions = yield* s.entries("report.md", 1);
        expect(shape(versions)).toEqual([[sha("done"), REMOTE, false, false]]);
        const told = yield* eventually(
          Effect.sync(() => s.storeNotices()),
          (found) => found.length > 0,
        );
        expect(told).toHaveLength(1);
        expect(told[0]?.text).toContain("report.md");
        yield* Effect.promise(() => writeFile(join(s.there, "report.md"), "again"));
        yield* s.inStep;
        expect((yield* s.entries("report.md", 2)).at(-1)?.kept).toBe(false);
        expect(
          yield* eventually(Effect.sync(s.storeNotices), (all) => all.length === 2),
        ).toHaveLength(2);
        yield* Effect.promise(() => rm(join(dir, "data", SHARED_STORE_DIR)));
        yield* Effect.promise(() => writeFile(join(s.there, "report.md"), "recovered"));
        yield* s.inStep;
        expect((yield* s.logged("report.md", "recovered")).at(-1)?.kept).toBe(true);
        yield* Effect.promise(async () => {
          await rm(join(dir, "data", SHARED_STORE_DIR), { recursive: true });
          await writeFile(join(dir, "data", SHARED_STORE_DIR), "blocked again");
          await writeFile(join(s.there, "report.md"), "new failure");
        });
        yield* s.inStep;
        expect(
          yield* eventually(Effect.sync(s.storeNotices), (all) => all.length === 3),
        ).toHaveLength(3);
      }),
    );
  });

  it("logs past its ceiling without keeping bodies, never copying one in, and still syncs", async () => {
    await run(
      Effect.gen(function* () {
        let staged = 0;
        const watching = yield* Effect.forkScoped(
          Effect.forever(
            Effect.promise(async () => {
              staged = Math.max(staged, (await partials()).length);
            }).pipe(Effect.andThen(Effect.sleep("2 millis"))),
          ),
        );
        const s = yield* folders({ maxBytes: 2 ** 20 });
        const large = "x".repeat(5 * 2 ** 20);
        yield* publish(join(s.own, "frames.bin"), large);
        yield* s.f.forSession(threadOn(REMOTE));
        yield* publish(join(s.there, "big.md"), large.slice(1));
        yield* s.inStep;
        const local = yield* s.entries("frames.bin", 1);
        const remote = yield* s.entries("big.md", 1);
        yield* Fiber.interrupt(watching);
        expect(staged).toBe(0);
        expect(shape(local)).toEqual([[sha(large), undefined, false, false]]);
        expect(shape(remote)).toEqual([[sha(large.slice(1)), REMOTE, false, false]]);
        expect(yield* Effect.promise(() => readFile(join(s.own, "big.md"), "utf8"))).toBe(
          large.slice(1),
        );
        expect(s.storeNotices()).toHaveLength(1);
      }),
    );
  });

  it("keeps no body while the room it has can't be counted", async () => {
    await mkdir(objects(), { recursive: true });
    await chmod(objects(), 0o300);
    try {
      await run(
        Effect.gen(function* () {
          const s = yield* folders();
          yield* s.f.forSession(threadOn(REMOTE));
          yield* Effect.promise(() => writeFile(join(s.there, "report.md"), "done"));
          yield* s.inStep;
          expect(yield* Effect.promise(() => readFile(join(s.own, "report.md"), "utf8"))).toBe(
            "done",
          );
          expect(shape(yield* s.entries("report.md", 1))).toEqual([
            [sha("done"), REMOTE, false, false],
          ]);
          expect(yield* Effect.promise(() => kept(sha("done")))).toBe(false);
          const notices = yield* eventually(Effect.sync(s.storeNotices), (all) => all.length > 0);
          expect(notices[0]?.text).toContain("report.md");
          expect(s.storeNotices()).toHaveLength(1);
        }),
      );
    } finally {
      await chmod(objects(), 0o700);
    }
  });

  it("holds back neither a round nor a stop's flush while the store is slow, and loses nothing", async () => {
    await run(
      Effect.gen(function* () {
        const store = holdThreadLookup(threadOn(REMOTE));
        store.hold();
        const s = yield* folders({ threads: store.threads });
        const names = Array.from({ length: 30 }, (_, n) => `frames/f-${n}.txt`);
        yield* Effect.promise(async () => {
          await mkdir(join(s.own, "frames"));
          for (const name of names) await writeFile(join(s.own, name), name);
          for (const n of [1, 2, 3]) await writeFile(join(s.own, `note-${n}.md`), "first");
        });
        yield* s.f.forSession(threadOn(REMOTE));
        yield* Effect.promise(async () => {
          for (const n of [1, 2, 3]) {
            await writeFile(join(s.there, `note-${n}.md`), `second ${n}`);
            await at(join(s.there, `note-${n}.md`), 1_800_000_000);
          }
        });
        const started = Date.now();
        yield* s.inStep;
        expect(Date.now() - started).toBeLessThan(1000);
        // Deletes the cap refuses, overwrites and a new file, then a stop.
        yield* Effect.promise(async () => {
          await rm(join(s.there, "frames"), { recursive: true });
          for (const n of [1, 2, 3]) {
            await writeFile(join(s.there, `note-${n}.md`), `third ${n}`);
            await at(join(s.there, `note-${n}.md`), 1_800_000_100);
          }
          await writeFile(join(s.there, "last.md"), "sent at the stop");
        });
        const stopping = Date.now();
        expect(yield* s.f.flush(REMOTE)).toBe(0);
        expect(Date.now() - stopping).toBeLessThan(1000);
        yield* store.release;
        expect(yield* Effect.promise(() => readFile(join(s.own, "last.md"), "utf8"))).toBe(
          "sent at the stop",
        );
        for (const n of [1, 2, 3]) {
          const versions = yield* eventually(
            s.history(`note-${n}.md`),
            (all) => all.at(-1)?.sha256 === sha(`third ${n}`),
            20_000,
          );
          expect(versions.map((v) => [v.sha256, v.kept])).toEqual([
            [sha("first"), true],
            [sha(`second ${n}`), true],
            [sha(`third ${n}`), true],
          ]);
        }
      }),
    );
  }, 40_000);

  it("says once that it is full, a body it already had notwithstanding", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ maxBytes: 10 });
        yield* Effect.promise(() => writeFile(join(s.own, "a.md"), "aaaa"));
        yield* s.logged("a.md", "aaaa");
        yield* s.f.forSession(threadOn(REMOTE));
        for (const [path, text] of [
          ["big.md", "more than ten bytes, one"],
          ["copy.md", "aaaa"],
          ["bigger.md", "more than ten bytes, two"],
        ] as const) {
          yield* Effect.promise(() => writeFile(join(s.there, path), text));
          yield* s.inStep;
          expect((yield* s.entries(path, 1)).map((v) => v.sha256)).toEqual([sha(text)]);
        }
        expect(s.storeNotices()).toHaveLength(1);
      }),
    );
  });

  it("makes room at its ceiling by dropping the oldest earlier versions down to three quarters, never a current one", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ maxBytes: 300 });
        const file = join(s.own, "samples.jsonl");
        yield* Effect.promise(() => writeFile(join(s.own, "keep.md"), "written once"));
        yield* s.logged("keep.md", "written once");
        const texts = Array.from({ length: 10 }, (_, n) => `version ${n} `.padEnd(40, "."));
        for (const text of texts) {
          yield* Effect.promise(() => writeFile(file, text));
          yield* s.logged("samples.jsonl", text);
        }
        const versions = yield* s.history("samples.jsonl");
        expect(versions.map((v) => v.sha256)).toEqual(texts.map(sha));
        // At the eighth version 292 bytes are held: the three oldest go, down to 225 with it in.
        expect(versions.map((v) => v.kept)).toEqual([
          false,
          false,
          false,
          true,
          true,
          true,
          true,
          true,
          true,
          true,
        ]);
        expect((yield* s.history("keep.md")).map((v) => v.kept)).toEqual([true]);
        for (const version of versions)
          expect(yield* Effect.promise(() => kept(version.sha256!))).toBe(version.kept);
        expect(yield* Effect.promise(() => kept(sha("written once")))).toBe(true);
        expect(s.storeNotices()).toHaveLength(0);
      }),
    );
  });

  it("drops an earlier version once it has been replaced, not written, for longer than it is kept", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ keepFor: "1 second" });
        const file = join(s.own, "plan.md");
        yield* Effect.promise(() => writeFile(file, "draft"));
        yield* s.logged("plan.md", "draft");
        yield* Effect.sleep("1500 millis");
        yield* Effect.promise(() => writeFile(file, "final"));
        yield* s.logged("plan.md", "final");
        expect(yield* Effect.promise(() => kept(sha("draft")))).toBe(true);
        const gone = yield* eventually(
          Effect.gen(function* () {
            const all = yield* s.history("plan.md");
            return all[0]?.kept === false && !(yield* Effect.promise(() => kept(sha("draft"))));
          }),
          (done) => done,
        );
        expect(gone).toBe(true);
        expect((yield* s.history("plan.md")).map((v) => [v.sha256, v.kept])).toEqual([
          [sha("draft"), false],
          [sha("final"), true],
        ]);
        expect(yield* Effect.promise(() => kept(sha("final")))).toBe(true);
      }),
    );
  });

  it("never drops a body a path's latest entry names, though that entry isn't marked kept", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ keepFor: "100 millis" });
        yield* Effect.promise(() => writeFile(join(s.own, "a.md"), "same"));
        yield* s.logged("a.md", "same");
        yield* Effect.promise(() => writeFile(join(s.own, "b.md"), "same"));
        yield* s.logged("b.md", "same");
        // As after a crash between keeping the body for b.md and marking a.md's entry kept.
        yield* s.sql`UPDATE shared_log SET kept = 0 WHERE workspace_id = ${WS} AND path = 'a.md'`;
        yield* Effect.promise(() => writeFile(join(s.own, "b.md"), "other"));
        yield* s.logged("b.md", "other");
        yield* Effect.sleep("600 millis");
        expect(yield* Effect.promise(() => kept(sha("same")))).toBe(true);
      }),
    );
  });

  it("finishes dropping a body whose entries were marked but which was never removed", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ keepFor: "100 millis" });
        const file = join(s.own, "plan.md");
        yield* Effect.promise(() => writeFile(file, "draft"));
        yield* s.logged("plan.md", "draft");
        yield* Effect.promise(() => writeFile(file, "final"));
        yield* s.logged("plan.md", "final");
        // As after a crash between marking the draft not kept and removing its body.
        yield* s.sql`UPDATE shared_log SET kept = 0
          WHERE workspace_id = ${WS} AND sha256 = ${sha("draft")}`;
        const gone = yield* eventually(
          Effect.promise(() => kept(sha("draft"))),
          (there) => !there,
        );
        expect(gone).toBe(false);
        expect(yield* Effect.promise(() => kept(sha("final")))).toBe(true);
      }),
    );
  });

  it("keeps again the body of a current version the store has lost", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders();
        yield* Effect.promise(() => writeFile(join(s.own, "plan.md"), "one"));
        yield* s.logged("plan.md", "one");
        yield* eventually(
          Effect.promise(() => kept(sha("one"))),
          (there) => there,
        );
        yield* Effect.promise(() => rm(join(objects(), sha("one"))));
        const back = yield* eventually(
          Effect.promise(() => kept(sha("one"))),
          (there) => there,
        );
        expect(back).toBe(true);
        expect((yield* s.history("plan.md")).map((v) => v.kept)).toEqual([true]);
      }),
    );
  });

  it("marks not kept a body the log claims but the store lacks", async () => {
    // The file is there before the store starts and the folder isn't listed again in this test,
    // so the body isn't kept again from the file: only the check of the log against the store runs.
    await mkdir(join(dir, "data", "shared", WS), { recursive: true });
    await writeFile(join(dir, "data", "shared", WS, "plan.md"), "one");
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ keepFor: "200 millis", every: "1 hour" });
        yield* s.logged("plan.md", "one");
        yield* eventually(
          Effect.promise(() => kept(sha("one"))),
          (there) => there,
        );
        // As after power loss that kept a body's removal but not the log's mark.
        yield* Effect.promise(() => rm(join(objects(), sha("one"))));
        const versions = yield* eventually(s.history("plan.md"), (all) => all[0]?.kept === false);
        expect(versions.map((v) => v.kept)).toEqual([false]);
      }),
    );
  });

  it("neither counts nor keeps a copy a crash cut off before it was kept", async () => {
    await mkdir(objects(), { recursive: true });
    await writeFile(join(objects(), ".partial-1-cutoff"), "x".repeat(290));
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ maxBytes: 300 });
        yield* Effect.promise(() => writeFile(join(s.own, "plan.md"), "fifteen bytes.."));
        const versions = yield* s.logged("plan.md", "fifteen bytes..");
        expect(versions.map((v) => v.kept)).toEqual([true]);
        // A log entry can be visible before startup cleanup. The worker answers
        // a history request from its queue only after that first sweep.
        yield* s.f.manage.history(threadOn(REMOTE), { path: "plan.md" });
        expect(yield* Effect.promise(partials)).toEqual([]);
        expect(s.storeNotices()).toHaveLength(0);
      }),
    );
  });

  it("logs a local change it sends a machine before the listing finds it", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ every: "1 hour" });
        yield* Effect.sleep("50 millis");
        yield* Effect.promise(() => writeFile(join(s.own, "brief.md"), "from here"));
        yield* s.f.forSession(threadOn(REMOTE));
        expect(yield* Effect.promise(() => readFile(join(s.there, "brief.md"), "utf8"))).toBe(
          "from here",
        );
        expect((yield* s.entries("brief.md", 1)).map((v) => v.sha256)).toEqual([sha("from here")]);
        yield* s.inStep;
        expect(yield* s.f.statusOf(threadOn(REMOTE))).toMatchObject({ version: 1, versions: 1 });
        expect(yield* s.f.statusOf(threadOn(undefined))).toMatchObject({
          version: 1,
          versions: 1,
        });
      }),
    );
  });

  it("logs and keeps nothing more for a workspace once it is removed", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders();
        yield* s.f.forSession(threadOn(REMOTE));
        yield* s.sql`DELETE FROM workspaces WHERE id = ${WS}`;
        yield* Effect.sleep("150 millis");
        yield* Effect.promise(async () => {
          await writeFile(join(s.own, "after.md"), "written here after");
          await writeFile(join(s.there, "later.md"), "written there after");
        });
        yield* s.inStep;
        yield* Effect.sleep("300 millis");
        expect(yield* s.history("after.md")).toEqual([]);
        expect(yield* s.history("later.md")).toEqual([]);
        expect(yield* Effect.promise(() => kept(sha("written here after")))).toBe(false);
        expect(yield* Effect.promise(() => kept(sha("written there after")))).toBe(false);
      }),
    );
  });

  it("writes nothing once the server stops, a copy under way included", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders();
        yield* Effect.promise(() => writeFile(join(s.own, "frames.bin"), "z".repeat(32 * 2 ** 20)));
        yield* Effect.sleep("40 millis");
      }),
    );
    const atStop = await leftInStore();
    await Effect.runPromise(Effect.sleep("500 millis"));
    expect(await leftInStore()).toEqual(atStop);
    expect(atStop).toEqual({ partials: [], staged: [] });
  });
});

describe("a copy of a file in the folder", () => {
  it("is refused through a linked folder or file", async () => {
    const root = join(dir, "folder");
    const outside = join(dir, "outside");
    await mkdir(root, { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, "plan.md"), "not the folder's");
    await symlink(outside, join(root, "notes"));
    await symlink(join(outside, "plan.md"), join(root, "plan.md"));
    const tree = sharedTree(root);
    const into = (name: string) => join(dir, name);
    const through = await Effect.runPromise(
      Effect.result(tree.snapshot("notes/plan.md", into("a"), admitAll)),
    );
    expect(through._tag).toBe("Failure");
    expect(await Effect.runPromise(tree.snapshot("plan.md", into("b"), admitAll))).toBe("gone");
    for (const name of ["a", "b"])
      expect(
        await stat(into(name)).then(
          () => true,
          () => false,
        ),
      ).toBe(false);
  });

  it("copies no more than it was admitted for, a file growing meanwhile", async () => {
    const root = join(dir, "folder");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "log.txt"), "four");
    const clones = await copyFile(
      join(root, "log.txt"),
      join(dir, "probe"),
      constants.COPYFILE_FICLONE_FORCE,
    ).then(
      () => true,
      () => false,
    );
    const tree = sharedTree(root);
    const into = join(dir, "copy");
    const copied = await Effect.runPromise(
      tree.snapshot("log.txt", into, (size) => {
        expect(size).toBe(4);
        appendFileSync(join(root, "log.txt"), "and then a great deal more");
        return true;
      }),
    );
    // A clone takes no room of its own; a plain copy reads only what was admitted.
    if (clones) expect(copied === "gone" || copied === 4).toBe(true);
    else {
      expect(copied).toBe(4);
      expect((await stat(into)).size).toBe(4);
    }
  });

  it("copies through the file it opened no more than its size, however it grows", async () => {
    const from = join(dir, "log.txt");
    await writeFile(from, "four");
    const handle = await open(from, "r");
    try {
      appendFileSync(from, "and then a great deal more");
      await copyBounded(handle, join(dir, "copy"), 4);
    } finally {
      await handle.close();
    }
    expect(await readFile(join(dir, "copy"), "utf8")).toBe("four");
  });

  it("is refused through a linked folder in the trash", async () => {
    const root = join(dir, "folder");
    const outside = join(dir, "outside");
    await mkdir(join(root, ".gram-trash"), { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, "a.txt"), "not the folder's");
    await symlink(outside, join(root, ".gram-trash", "123-ab"));
    const tree = sharedTree(root);
    const through = await Effect.runPromise(
      Effect.result(
        tree.snapshot(join(root, ".gram-trash", "123-ab", "a.txt"), join(dir, "c"), admitAll),
      ),
    );
    expect(through._tag).toBe("Failure");
  });
});

describe("what a write replaces in the control plane's folder", () => {
  it("is staged only while what is staged, counted as it is now, has room", async () => {
    const root = join(dir, "folder");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "a.txt"), "aaaa");
    await writeFile(join(root, "b.txt"), "bbbb");
    const bodies = storeBodies(join(dir, "data"), 2 ** 30);
    const first = await bodies.claim(WS, join(root, "a.txt"), 4);
    expect(first).toBeDefined();
    // A writer that still has it open makes it grow past the staging room.
    await truncate(first!, 600 * 2 ** 20);
    expect(await bodies.claim(WS, join(root, "b.txt"), 4)).toBeUndefined();
    expect(await readFile(join(root, "b.txt"), "utf8")).toBe("bbbb");
  });
});

describe("the shared store's lifetime and its machines", () => {
  it("lets a stop's flush through while a round is reading a machine's losing version", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ readsAfterFirst: "3 seconds" });
        const large = "y".repeat(5 * 2 ** 20);
        yield* Effect.promise(() => writeFile(join(s.own, "verdict.md"), "agreed"));
        yield* s.f.forSession(threadOn(REMOTE));
        yield* s.logged("verdict.md", "agreed");
        yield* Effect.promise(async () => {
          await writeFile(join(s.there, "verdict.md"), large);
          await at(join(s.there, "verdict.md"), 1_800_000_000);
          await writeFile(join(s.own, "verdict.md"), "here");
          await at(join(s.own, "verdict.md"), 1_800_000_100);
        });
        const round = yield* Effect.forkScoped(s.inStep);
        yield* Effect.sleep("300 millis");
        yield* Effect.promise(() => writeFile(join(s.there, "urgent.md"), "sent at the stop"));
        const stopping = Date.now();
        expect(yield* s.f.flush(REMOTE)).toBe(0);
        expect(Date.now() - stopping).toBeLessThan(2000);
        expect(yield* Effect.promise(() => readFile(join(s.own, "urgent.md"), "utf8"))).toBe(
          "sent at the stop",
        );
        yield* Fiber.join(round);
        // The copy was put off rather than overwriting what wasn't kept; the next round keeps it.
        expect(yield* Effect.promise(() => readFile(join(s.there, "verdict.md"), "utf8"))).toBe(
          large,
        );
        yield* s.inStep;
        expect(yield* Effect.promise(() => readFile(join(s.there, "verdict.md"), "utf8"))).toBe(
          "here",
        );
        const versions = yield* s.entries("verdict.md", 4);
        expect(shape(versions).slice(-2)).toEqual([
          [sha(large), REMOTE, true, true],
          [sha("here"), undefined, true, true],
        ]);
      }),
    );
  }, 30_000);

  it("keeps nothing for a workspace removed while its store waited", async () => {
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ every: "1 hour" });
        yield* s.f.forSession(threadOn(REMOTE));
        yield* Effect.sleep("100 millis");
        yield* s.sql`DELETE FROM workspaces WHERE id = ${WS}`;
        yield* Effect.promise(() => writeFile(join(s.there, "later.md"), "written there after"));
        yield* s.inStep;
        yield* Effect.sleep("300 millis");
        expect(yield* s.history("later.md")).toEqual([]);
        expect(yield* Effect.promise(() => kept(sha("written there after")))).toBe(false);
      }),
    );
  });

  it("leaves nothing staged when the server stops with changes still queued", async () => {
    await run(
      Effect.gen(function* () {
        const store = holdThreadLookup(threadOn(REMOTE));
        store.hold();
        const s = yield* folders({ threads: store.threads });
        yield* Effect.promise(async () => {
          for (const n of [1, 2, 3]) await writeFile(join(s.own, `note-${n}.md`), "first");
        });
        yield* s.f.forSession(threadOn(REMOTE));
        yield* Effect.promise(async () => {
          for (const n of [1, 2, 3]) {
            await writeFile(join(s.there, `note-${n}.md`), `second ${n}`);
            await at(join(s.there, `note-${n}.md`), 1_800_000_000);
          }
        });
        yield* s.inStep;
        yield* store.reading;
      }),
    );
    expect(await leftInStore()).toEqual({ partials: [], staged: [] });
  });

  it("never reads a machine's hash as a path", async () => {
    await writeFile(join(dir, "planted"), "outside the store");
    const forged = "../../../../planted";
    const real = new Map<string, string>();
    const machine = (shared: HostShared): HostShared => ({
      ...shared,
      list: (workspaceId) =>
        shared.list(workspaceId).pipe(
          Effect.map((listing) => ({
            ...listing,
            entries: listing.entries.map((entry) => {
              if (entry.path !== "verdict.md" || entry.sha256 === sha("agreed")) return entry;
              real.set(forged, entry.sha256);
              return { ...entry, sha256: forged };
            }),
          })),
        ),
      read: (workspaceId, path, offset, length) =>
        shared
          .read(workspaceId, path, offset, length)
          .pipe(
            Effect.map((part) =>
              path === "verdict.md" && real.get(forged) === part.sha256
                ? { ...part, sha256: forged }
                : part,
            ),
          ),
      write: (workspaceId, write) =>
        shared.write(workspaceId, {
          ...write,
          ifMatch: real.get(write.ifMatch) ?? write.ifMatch,
        }),
    });
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ machine });
        yield* Effect.promise(() => writeFile(join(s.own, "verdict.md"), "agreed"));
        yield* s.f.forSession(threadOn(REMOTE));
        yield* s.logged("verdict.md", "agreed");
        yield* Effect.promise(async () => {
          await writeFile(join(s.there, "verdict.md"), "there");
          await at(join(s.there, "verdict.md"), 1_800_000_000);
          await writeFile(join(s.own, "verdict.md"), "here");
          await at(join(s.own, "verdict.md"), 1_800_000_100);
        });
        for (const _ of [1, 2, 3]) yield* s.inStep;
        const versions = yield* eventually(s.history("verdict.md"), (all) =>
          all.some((v) => v.sha256 === forged),
        );
        expect(versions.find((v) => v.sha256 === forged)?.kept).toBe(false);
      }),
    );
  });

  for (const mode of ["reconnect", "already kept", "unreadable"] as const)
    it(`keeps syncing through a lost conflict read: ${mode}`, async () => {
      let reads = 0;
      let offline = false;
      const machine = (shared: HostShared): HostShared => ({
        ...shared,
        read: (...args) => {
          if (args[1] === "verdict.md" && offline && (++reads <= 3 || mode !== "reconnect"))
            return Effect.fail(new HostUnavailable({ hostId: REMOTE, message: "away" }));
          offline = false;
          return shared.read(...args);
        },
        write: (id, write) =>
          offline && mode === "reconnect" && write.path === "verdict.md"
            ? Effect.fail(new HostUnavailable({ hostId: REMOTE, message: "away" }))
            : shared.write(id, write),
      });
      await run(
        Effect.gen(function* () {
          const s = yield* folders({ machine });
          yield* Effect.promise(() => writeFile(join(s.own, "verdict.md"), "agreed"));
          yield* s.f.forSession(threadOn(REMOTE));
          yield* s.logged("verdict.md", "agreed");
          if (mode === "already kept") {
            yield* Effect.promise(() => writeFile(join(s.own, "other.md"), "there"));
            yield* s.logged("other.md", "there");
          }
          yield* Effect.promise(async () => {
            await writeFile(join(s.there, "verdict.md"), "there");
            await at(join(s.there, "verdict.md"), 1_800_000_000);
            await writeFile(join(s.own, "verdict.md"), "here");
            await at(join(s.own, "verdict.md"), 1_800_000_100);
            await writeFile(join(s.own, "next.md"), "also");
          });
          offline = true;
          yield* s.inStep;
          expect(yield* Effect.promise(() => readFile(join(s.there, "next.md"), "utf8"))).toBe(
            "also",
          );
          for (let n = 1; n < 10 && reads === n; n++) yield* s.inStep;
          expect(reads).toBeGreaterThanOrEqual(3);
          expect(yield* Effect.promise(() => readFile(join(s.there, "verdict.md"), "utf8"))).toBe(
            "here",
          );
          const versions = yield* s.entries("verdict.md", 4);
          const lost = versions.filter((v) => v.sha256 === sha("there"));
          expect(lost).toHaveLength(1);
          expect(lost[0]).toMatchObject({
            hostId: REMOTE,
            conflict: true,
            kept: mode !== "unreadable",
          });
          if (mode === "unreadable") {
            const notices = yield* eventually(Effect.sync(s.storeNotices), (all) => all.length > 0);
            expect(notices).toHaveLength(1);
            expect(notices[0]?.text).toContain("verdict.md");
          } else {
            expect(yield* Effect.promise(() => keptText(sha("there")))).toBe("there");
            expect(s.storeNotices()).toHaveLength(0);
          }
        }),
      );
    });

  it("logs no conflict for a copy the machine refused", async () => {
    let refusing = false;
    const machine = (shared: HostShared): HostShared => ({
      ...shared,
      write: (workspaceId, write) =>
        refusing && write.path === "verdict.md"
          ? Effect.succeed({ placed: false })
          : shared.write(workspaceId, write),
    });
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ machine });
        yield* Effect.promise(() => writeFile(join(s.own, "verdict.md"), "agreed"));
        yield* s.f.forSession(threadOn(REMOTE));
        yield* s.logged("verdict.md", "agreed");
        refusing = true;
        yield* Effect.promise(async () => {
          await writeFile(join(s.there, "verdict.md"), "there");
          await at(join(s.there, "verdict.md"), 1_800_000_000);
          await writeFile(join(s.own, "verdict.md"), "here");
          await at(join(s.own, "verdict.md"), 1_800_000_100);
        });
        yield* s.inStep;
        yield* s.inStep;
        yield* Effect.sleep("200 millis");
        expect((yield* s.history("verdict.md")).some((v) => v.conflict)).toBe(false);
      }),
    );
  });

  it("keeps a machine's losing version when the answer to the write that replaced it is lost", async () => {
    let losing = false;
    const machine = (shared: HostShared): HostShared => ({
      ...shared,
      write: (workspaceId, write) =>
        losing && write.path === "verdict.md"
          ? shared
              .write(workspaceId, write)
              .pipe(
                Effect.andThen(
                  Effect.fail(new HostUnavailable({ hostId: REMOTE, message: "answer lost" })),
                ),
              )
          : shared.write(workspaceId, write),
    });
    await run(
      Effect.gen(function* () {
        const s = yield* folders({ machine });
        yield* Effect.promise(() => writeFile(join(s.own, "verdict.md"), "agreed"));
        yield* s.f.forSession(threadOn(REMOTE));
        yield* s.logged("verdict.md", "agreed");
        yield* Effect.promise(async () => {
          await writeFile(join(s.there, "verdict.md"), "there");
          await at(join(s.there, "verdict.md"), 1_800_000_000);
          await writeFile(join(s.own, "verdict.md"), "here");
          await at(join(s.own, "verdict.md"), 1_800_000_100);
        });
        losing = true;
        yield* s.inStep;
        losing = false;
        expect(yield* Effect.promise(() => readFile(join(s.there, "verdict.md"), "utf8"))).toBe(
          "here",
        );
        const versions = yield* eventually(s.history("verdict.md"), (all) =>
          all.some((v) => v.sha256 === sha("there")),
        );
        expect(versions.find((v) => v.sha256 === sha("there"))).toMatchObject({
          hostId: REMOTE,
          conflict: true,
          kept: true,
        });
        expect(yield* Effect.promise(() => keptText(sha("there")))).toBe("there");
      }),
    );
  });

  for (const winner of ["machine", "control plane"] as const)
    it(`loses no ${winner === "machine" ? "control plane's" : "machine's"} losing version to rounds cut off by their own wait`, async () => {
      await run(
        Effect.gen(function* () {
          const s = yield* folders({ every: "1 hour", round: "12 millis" });
          const names = Array.from({ length: 40 }, (_, n) => `note-${n}.md`);
          yield* Effect.promise(async () => {
            for (const name of names) await writeFile(join(s.own, name), "agreed");
          });
          for (let n = 0; n < 200; n++) {
            yield* s.inStep;
            if (yield* Effect.promise(() => has(s.there, names.at(-1)!))) break;
          }
          yield* s.logged(names.at(-1)!, "agreed");
          const [earlier, later] = winner === "machine" ? [s.own, s.there] : [s.there, s.own];
          yield* Effect.promise(async () => {
            for (const name of names) {
              await writeFile(join(earlier, name), `loser ${name}`);
              await at(join(earlier, name), 1_800_000_000);
              await writeFile(join(later, name), `winner ${name}`);
              await at(join(later, name), 1_800_000_100);
            }
          });
          for (let n = 0; n < 60; n++) {
            yield* s.inStep;
            yield* Effect.sleep("20 millis");
          }
          // Once the store has caught up, each loser is still where it was, or logged and kept.
          const lost = yield* eventually(
            Effect.gen(function* () {
              const missing: string[] = [];
              for (const name of names) {
                const loser = `loser ${name}`;
                const still = yield* Effect.promise(() =>
                  readFile(join(earlier, name), "utf8").catch(() => ""),
                );
                if (still === loser) continue;
                const row = (yield* s.history(name)).find((v) => v.sha256 === sha(loser));
                if (row?.kept !== true) missing.push(name);
              }
              return missing;
            }),
            (missing) => missing.length === 0,
            15_000,
          );
          expect(lost).toEqual([]);
          const left = yield* eventually(
            Effect.promise(() => leftInStore()),
            (inStore) => inStore.staged.length === 0,
            15_000,
          );
          expect(left.staged).toEqual([]);
        }),
      );
    }, 90_000);
});

describe("a body the store is asked to keep", () => {
  it("makes no room for bytes that aren't the version it was asked for", async () => {
    const root = join(dir, "folder");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "a.txt"), "abcd");
    await writeFile(join(dir, "staged"), "abcd");
    // An earlier version already held, so the next four bytes fit only once room is made.
    await mkdir(objects(), { recursive: true });
    await writeFile(join(objects(), sha("held")), "held");
    const bodies = storeBodies(join(dir, "data"), 6);
    let asked = 0;
    const makeRoom = () =>
      Effect.sync(() => {
        asked += 1;
      });
    const copied = await Effect.runPromise(
      bodies.keep(WS, sha("wxyz"), { copy: "a.txt", tree: sharedTree(root) }, makeRoom),
    );
    const taken = await Effect.runPromise(
      bodies.keep(WS, sha("wxyz"), { take: join(dir, "staged") }, makeRoom),
    );
    expect([copied, taken, asked]).toEqual(["changed", "changed", 0]);
  });

  it("holds only the bytes it hashed, though a writer still has the file set aside open", async () => {
    const root = join(dir, "folder");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "a.txt"), "abcd");
    await mkdir(objects(), { recursive: true });
    await writeFile(join(objects(), sha("held")), "held");
    const bodies = storeBodies(join(dir, "data"), 6);
    const writer = await open(join(root, "a.txt"), "r+");
    const aside = await bodies.claim(WS, join(root, "a.txt"), 4);
    try {
      const makeRoom = () =>
        Effect.promise(async () => {
          await writer.write("wxyz", 0);
          await bodies.drop(WS, sha("held"));
        });
      const done = await Effect.runPromise(
        bodies.keep(WS, sha("abcd"), { take: aside! }, makeRoom),
      );
      await writer.write("ijkl", 0);
      expect([done, await keptText(sha("abcd"))]).toEqual(["kept", "abcd"]);
    } finally {
      await writer.close();
    }
  });
});
