import { HostId, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharedFolderTools } from "../app-tools/file-tools.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { moveUnlessTaken } from "./held-files.ts";
import { sharedCalls, sharedOnHost } from "./host-shared.ts";
import { SHARED_LAZY_SMALL_BYTES } from "./lazy.ts";
import { sharedFolderNote } from "./note.ts";
import { makeSharedFolders } from "./shared-folders.ts";
import { type SharedStandIn, standInName, standInText } from "./stand-in.ts";
import { standInsLinkedBy, withStandIns } from "./stand-in-tree.ts";
import {
  inRoundOrder,
  NO_BASE,
  SHARED_STAND_INS_A_STEP,
  type SharedSide,
  type SharedStep,
  syncRound,
} from "./sync.ts";
import { sharedTree } from "./tree.ts";

// A lazy machine fetching what it holds as stand-ins, and what the review of lazy rounds asked of it.

let dir: string;
const MACHINE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");
const THREAD = ThreadId.make("t-1");
const thread = {
  id: THREAD,
  workspaceId: WS,
  checkout: { path: "/work", hostId: MACHINE },
} as unknown as Thread;
const store: Pick<ThreadStoreShape, "getThread"> = { getThread: () => Effect.succeed(thread) };
const BIG = "x".repeat(SHARED_LAZY_SMALL_BYTES + 1);

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const put = async (root: string, path: string, text: string) => {
  const file = join(root, ...path.split("/"));
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text);
};
const exists = (root: string, path: string) =>
  stat(join(root, ...path.split("/"))).then(
    () => true,
    () => false,
  );
const text = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");
const standInOf = (path: string, body: string): SharedStandIn => ({
  path,
  sha256: sha(body),
  size: Buffer.byteLength(body),
  mtimeMs: 1_790_000_000_000,
});

const entry = (path: string, size: number) => ({ path, size, mtimeMs: 1, sha256: sha(path) });

const calls = () => {
  const asked: string[] = [];
  const client = new Proxy(
    {},
    {
      get: (_, name: string) => (payload: unknown) => {
        asked.push(name);
        return Effect.succeed(name === "host.shared.standIns" ? { placed: [true] } : payload);
      },
    },
  ) as Parameters<typeof sharedCalls>[0];
  return { asked, client };
};

const setUp = async (paths: ReadonlyArray<string>) => {
  const server = sharedTree(join(dir, "server"));
  const host = withStandIns(sharedTree(join(dir, "host")));
  await run(host.open);
  for (const path of paths) await put(server.root, path, `${BIG}${path}`);
  const side: SharedSide = {
    ...host,
    placeStandIns: (standIns) =>
      Effect.forEach(standIns, ({ ifMatch, ...standIn }) =>
        host.placeStandIn(standIn, ifMatch).pipe(Effect.map(({ placed }) => placed)),
      ),
  };
  const round = (base: Parameters<typeof syncRound>[2]) =>
    run(syncRound(server, side, base, undefined, { lazy: { pinned: new Set() } }));
  const first = await round(NO_BASE);
  expect(first.remote.toSorted()).toEqual([...paths].toSorted());
  return { server, host, round, first };
};

const deletesNothing = async (
  moves: ReadonlyArray<readonly [string, string]>,
  paths: ReadonlyArray<string>,
  standInBack = true,
) => {
  const { server, host, round, first } = await setUp(paths);
  for (const [from, to] of moves) {
    await mkdir(join(host.root, ...to.split("/").slice(0, -1)), { recursive: true });
    await rename(join(host.root, ...from.split("/")), join(host.root, ...to.split("/")));
  }
  const done = await round(first.base);
  expect(done.deleted).toBe(0);
  for (const path of paths) {
    expect(await text(server.root, path)).toBe(`${BIG}${path}`);
    expect(await exists(host.root, standInName(path))).toBe(standInBack);
  }
  const again = await round(done.base);
  expect(again.deleted + again.copied).toBe(0);
  return host;
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-lazy-fetch-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const lazyFolders = (
  options: { readonly refuseWrites?: boolean; readonly listed?: { count: number } } = {},
) =>
  Effect.gen(function* () {
    const plain = sharedOnHost(join(dir, "machine"), { lazy: true });
    const shared: typeof plain = {
      ...plain,
      list: (workspaceId) =>
        Effect.sync(() => {
          if (options.listed !== undefined) options.listed.count += 1;
        }).pipe(Effect.andThen(plain.list(workspaceId))),
      write: (workspaceId, write) =>
        options.refuseWrites === true
          ? Effect.succeed({ placed: false })
          : plain.write(workspaceId, write),
    };
    const folders = yield* makeSharedFolders(
      join(dir, "data"),
      { get: (id) => Effect.succeed({ id, shared } as unknown as WorkerHost) },
      "1 hour",
      { round: "10 seconds", firstCopy: "10 seconds", named: "3 seconds" },
    );
    const tools = sharedFolderTools(store, folders, "20 millis", "5 seconds");
    const call = (name: "shared_get" | "shared_status", input: unknown) =>
      tools.find((tool) => tool.descriptor.name === name)!.handle(THREAD, input, {});
    return { folders, call, own: (yield* folders.folderOf(WS))! };
  });

describe("shared_get on a lazy machine", () => {
  it("brings the body in place of its stand-in, and the machine keeps it from then on", async () => {
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { folders, call, own } = yield* lazyFolders();
          yield* Effect.promise(() => put(own, "frames/1.png", BIG));
          const mirror = (yield* folders.forSession(thread))!;
          expect(yield* Effect.promise(() => exists(mirror, "frames/1.png"))).toBe(false);
          expect(yield* call("shared_get", { paths: ["<shared>/frames/1.png"] })).toEqual({
            files: [{ path: "<shared>/frames/1.png", here: true, sha256: sha(BIG) }],
          });
          expect(yield* Effect.promise(() => text(mirror, "frames/1.png"))).toBe(BIG);
          expect(yield* Effect.promise(() => exists(mirror, standInName("frames/1.png")))).toBe(
            false,
          );
          yield* Effect.promise(() => put(own, "frames/1.png", `${BIG}2`));
          yield* (yield* folders.placesOf(thread))!.inStep;
          expect(yield* Effect.promise(() => text(mirror, "frames/1.png"))).toBe(`${BIG}2`);
        }),
      ),
    );
  });

  it("counts stand-ins apart from what has arrived, and the note says how to fetch them", async () => {
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { folders, call, own } = yield* lazyFolders();
          yield* Effect.promise(() => put(own, "a.png", BIG));
          yield* Effect.promise(() => put(own, "b.md", "small"));
          const mirror = (yield* folders.forSession(thread))!;
          const status = (yield* folders.statusOf(thread))!;
          expect(status).toMatchObject({ files: 2, arrived: 1, standIns: 1 });
          expect(yield* call("shared_status", {})).toMatchObject({ arrived: 1, standIns: 1 });
          const note = sharedFolderNote(mirror, status);
          expect(note).not.toContain("still arriving");
          expect(note).toContain(".gram-remote");
        }),
      ),
    );
  });

  it("brings a file whose stand-in beside it isn't one Gram wrote, and leaves that one as it is", async () => {
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { folders, call, own } = yield* lazyFolders();
          yield* Effect.promise(() => put(own, "a.png", BIG));
          const mirror = (yield* folders.forSession(thread))!;
          yield* Effect.promise(() => writeFile(join(mirror, standInName("a.png")), "my edit"));
          yield* (yield* folders.placesOf(thread))!.inStep;
          expect(yield* call("shared_get", { paths: ["a.png"] })).toMatchObject({
            files: [{ here: true }],
          });
          expect(yield* Effect.promise(() => text(mirror, "a.png"))).toBe(BIG);
          expect(yield* Effect.promise(() => text(mirror, standInName("a.png")))).toBe("my edit");
          expect(yield* Effect.promise(() => text(own, "a.png"))).toBe(BIG);
        }),
      ),
    );
  });

  it("answers held, fetching nothing, for a path the machine's copy holds back", async () => {
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { folders, call, own } = yield* lazyFolders();
          yield* Effect.promise(() => put(own, "a.png", BIG));
          const mirror = (yield* folders.forSession(thread))!;
          yield* Effect.promise(async () => {
            await mkdir(join(mirror, "a.png", "inside"), { recursive: true });
          });
          yield* (yield* folders.placesOf(thread))!.inStep;
          const answer = yield* call("shared_get", { paths: ["a.png"] });
          expect(answer).toMatchObject({ files: [{ here: false, held: expect.any(String) }] });
          expect(yield* Effect.promise(() => text(own, "a.png"))).toBe(BIG);
        }),
      ),
    );
  });
});

describe("a lazy round, from its review", () => {
  it("copies small files down before it places stand-ins", () => {
    const steps: SharedStep[] = [
      { kind: "standIn", entry: entry("big", SHARED_LAZY_SMALL_BYTES * 4), ifMatch: "absent" },
      {
        kind: "copy",
        from: "server",
        entry: entry("large", SHARED_LAZY_SMALL_BYTES * 2),
        ifMatch: "absent",
      },
      { kind: "copy", from: "server", entry: entry("brief.md", 100), ifMatch: "absent" },
    ];
    expect(
      inRoundOrder(steps).map((step) => (step.kind === "delete" ? "" : step.entry.path)),
    ).toEqual(["brief.md", "big", "large"]);
  });

  it("places stand-ins a few at a step, so the budget is checked between them", async () => {
    const server = sharedTree(join(dir, "server"));
    const host = withStandIns(sharedTree(join(dir, "host")));
    await run(host.open);
    const count = SHARED_STAND_INS_A_STEP + 10;
    for (let n = 0; n < count; n += 1) await put(server.root, `f/${n}.png`, `${BIG}${n}`);
    const side: SharedSide = {
      ...host,
      placeStandIns: (standIns) =>
        Effect.forEach(standIns, ({ ifMatch, ...standIn }) =>
          host.placeStandIn(standIn, ifMatch).pipe(Effect.map(({ placed }) => placed)),
        ),
    };
    const done = await run(
      syncRound(
        server,
        side,
        NO_BASE,
        { steps: 1, within: "1 minute" },
        {
          lazy: { pinned: new Set() },
        },
      ),
    );
    expect(done.remote).toHaveLength(SHARED_STAND_INS_A_STEP);
    expect(done.left).toBe(10);
  });

  it.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "stops holding a path once its stand-in is back, though its bin couldn't be dropped",
    async () => {
      const root = join(dir, "host");
      const lockedOut = async () => {
        await chmod(root, 0o500);
        throw Object.assign(new Error("synthetic: the disk failed"), { code: "EIO" });
      };
      const host = standInsLinkedBy(sharedTree(root), lockedOut);
      await run(host.open);
      const old = standInOf("big.bin", "one");
      await run(standInsLinkedBy(sharedTree(root), moveUnlessTaken).placeStandIn(old, "absent"));
      try {
        await run(Effect.exit(host.placeStandIn(standInOf("big.bin", "two"), old.sha256)));
      } finally {
        await chmod(root, 0o700);
      }
      const trash = join(root, ".gram-trash");
      const [bin] = (await readdir(trash)).filter((name) => name.endsWith(".held"));
      await rename(join(trash, bin!, standInName("big.bin")), join(root, standInName("big.bin")));
      await rm(join(trash, bin!), { recursive: true });
      const listing = await run(host.list);
      expect(listing.held).not.toContain("big.bin");
      expect(listing.entries).toEqual([
        expect.objectContaining({ path: "big.bin", sha256: old.sha256, remote: true }),
      ]);
      expect(await text(root, standInName("big.bin"))).toBe(standInText(old));
    },
  );
});

describe("the hello's gate on stand-ins", () => {
  it("asks a host for stand-ins only when its hello names shared-lazy", async () => {
    const full = calls();
    expect(sharedCalls(full.client, (call) => call, false).placeStandIns).toBeUndefined();
    const lazy = calls();
    const shared = sharedCalls(lazy.client, (call) => call, true);
    expect(
      await run(
        shared.placeStandIns!(WS, [
          { path: "a", sha256: sha("a"), size: 1, mtimeMs: 1, ifMatch: "absent" },
        ]),
      ),
    ).toEqual([true]);
    expect(lazy.asked).toEqual(["host.shared.standIns"]);
  });
});

describe("a stand-in an agent moved", () => {
  it("within its folder is no delete: the stand-in comes back, and the moved one is held", async () => {
    const host = await deletesNothing(
      [[standInName("frames/a.png"), standInName("frames/b.png")]],
      ["frames/a.png"],
    );
    expect((await run(host.list)).held).toContain(standInName("frames/b.png"));
  });

  it("across folders is no delete", async () => {
    await deletesNothing(
      [[standInName("frames/a.png"), standInName("old/a.png")]],
      ["frames/a.png"],
    );
  });

  it("with its whole folder renamed is no delete, for any number of them", async () => {
    const paths = Array.from({ length: 30 }, (_, n) => `frames/${n}.png`);
    const { server, host, round, first } = await setUp(paths);
    await rename(join(host.root, "frames"), join(host.root, "archived"));
    const done = await round(first.base);
    expect(done.deleted).toBe(0);
    expect(done.refused).toEqual([]);
    expect((await readdir(join(server.root, "frames"))).length).toBe(30);
    expect((await readdir(join(host.root, "frames"))).length).toBe(30);
  });

  it("renamed to another name without its suffix is held, never sent up as a file", async () => {
    const host = await deletesNothing([[standInName("a.png"), "a.png.txt"]], ["a.png"]);
    expect((await run(host.list)).held).toContain("a.png.txt");
  });

  it("renamed to its own path is held, never sent up over the file it stands for", async () => {
    const host = await deletesNothing([[standInName("b.png"), "b.png"]], ["b.png"], false);
    expect((await run(host.list)).held).toContain("b.png");
  });

  it("is a delete only when it is removed outright", async () => {
    const { server, host, round, first } = await setUp(["a.png"]);
    await rm(join(host.root, standInName("a.png")));
    const held = await round(first.base);
    expect(held.deleted).toBe(0);
    const done = await round(held.base);
    expect(done.deleted).toBe(1);
    expect(await exists(server.root, "a.png")).toBe(false);
  });

  it("is no delete when it is gone for one listing only, as a move racing the walk is", async () => {
    const { server, host, round, first } = await setUp(["z/a.png"]);
    const hidden = join(host.root, ".moving");
    await mkdir(hidden, { recursive: true });
    await rename(join(host.root, "z", standInName("a.png")), join(hidden, "a.png.gram-remote"));
    const unseen = await round(first.base);
    expect(unseen.deleted).toBe(0);
    await mkdir(join(host.root, "a"), { recursive: true });
    await rename(join(hidden, "a.png.gram-remote"), join(host.root, "a", standInName("a.png")));
    const found = await round(unseen.base);
    expect(found.deleted).toBe(0);
    expect(await text(server.root, "z/a.png")).toBe(`${BIG}z/a.png`);
    expect(await exists(host.root, standInName("z/a.png"))).toBe(true);
    expect((await round(found.base)).deleted).toBe(0);
  });
});

describe("a move racing the first listing after a restart", () => {
  it("is no delete when the machine's host has just started", async () => {
    const { server, round, first } = await setUp(["z/a.png"]);
    const restarted = withStandIns(sharedTree(join(dir, "host")));
    const side: SharedSide = {
      ...restarted,
      placeStandIns: (standIns) =>
        Effect.forEach(standIns, ({ ifMatch, ...standIn }) =>
          restarted.placeStandIn(standIn, ifMatch).pipe(Effect.map(({ placed }) => placed)),
        ),
    };
    const hidden = join(dir, "host", ".moving");
    await mkdir(hidden, { recursive: true });
    await rename(join(dir, "host", "z", standInName("a.png")), join(hidden, "a.png.gram-remote"));
    const unseen = await run(
      syncRound(server, side, first.base, undefined, { lazy: { pinned: new Set() } }),
    );
    expect(unseen.deleted).toBe(0);
    await mkdir(join(dir, "host", "a"), { recursive: true });
    await rename(join(hidden, "a.png.gram-remote"), join(dir, "host", "a", standInName("a.png")));
    const found = await round(unseen.base);
    expect(found.deleted).toBe(0);
    expect(await text(server.root, "z/a.png")).toBe(`${BIG}z/a.png`);
    expect(await exists(join(dir, "host"), standInName("z/a.png"))).toBe(true);
  });

  it("is no delete when the control plane has just started, its record read back from disk", async () => {
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { folders, own } = yield* lazyFolders();
          yield* Effect.promise(() => put(own, "z/a.png", BIG));
          const mirror = (yield* folders.forSession(thread))!;
          expect(yield* Effect.promise(() => exists(mirror, standInName("z/a.png")))).toBe(true);
          yield* Effect.promise(async () => {
            await mkdir(join(mirror, ".moving"), { recursive: true });
            await rename(
              join(mirror, "z", standInName("a.png")),
              join(mirror, ".moving", "a.png.gram-remote"),
            );
          });
        }),
      ),
    );
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { folders, own } = yield* lazyFolders();
          const mirror = (yield* folders.forSession(thread))!;
          expect(yield* Effect.promise(() => text(own, "z/a.png"))).toBe(BIG);
          yield* Effect.promise(async () => {
            await mkdir(join(mirror, "a"), { recursive: true });
            await rename(
              join(mirror, ".moving", "a.png.gram-remote"),
              join(mirror, "a", standInName("a.png")),
            );
          });
          yield* (yield* folders.placesOf(thread))!.inStep;
          expect(yield* Effect.promise(() => text(own, "z/a.png"))).toBe(BIG);
          expect(yield* Effect.promise(() => exists(mirror, standInName("z/a.png")))).toBe(true);
        }),
      ),
    );
  });
});

describe("a record written before rounds kept the machine's stand-ins", () => {
  it("holds for one round every file the machine lost, so a racing move still deletes nothing", async () => {
    const { server, round, first } = await setUp(["z/a.png"]);
    const { remote: _, ...older } = first.base;
    const hidden = join(dir, "host", ".moving");
    await mkdir(hidden, { recursive: true });
    await rename(join(dir, "host", "z", standInName("a.png")), join(hidden, "a.png.gram-remote"));
    const unseen = await round(older);
    expect(unseen.deleted).toBe(0);
    expect(unseen.base.remote).toEqual([]);
    await mkdir(join(dir, "host", "a"), { recursive: true });
    await rename(join(hidden, "a.png.gram-remote"), join(dir, "host", "a", standInName("a.png")));
    expect((await round(unseen.base)).deleted).toBe(0);
    expect(await text(server.root, "z/a.png")).toBe(`${BIG}z/a.png`);
  });
});

describe("files a message names", () => {
  it("reach a lazy machine before the message does", async () => {
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { folders, own } = yield* lazyFolders();
          yield* Effect.promise(() => put(own, "handoff/frames.bin", BIG));
          yield* Effect.promise(() => put(own, "other.bin", `${BIG}other`));
          const mirror = (yield* folders.forSession(thread))!;
          expect(yield* Effect.promise(() => exists(mirror, "handoff/frames.bin"))).toBe(false);
          yield* folders.bringNamed(thread, "Start from <shared>/handoff/frames.bin.");
          expect(yield* Effect.promise(() => text(mirror, "handoff/frames.bin"))).toBe(BIG);
          expect(yield* Effect.promise(() => exists(mirror, "other.bin"))).toBe(false);
          expect(yield* folders.arrival(thread, "handoff/frames.bin")).toMatchObject({
            there: true,
          });
        }),
      ),
    );
  });
});

describe("files a message names that can't arrive", () => {
  it("hold the message for one round, not a round after round for the whole wait", async () => {
    const listed = { count: 0 };
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const { folders, own } = yield* lazyFolders({ refuseWrites: true, listed });
          yield* Effect.promise(() => put(own, "big.bin", BIG));
          yield* folders.forSession(thread);
          listed.count = 0;
          yield* folders.bringNamed(thread, "Read <shared>/big.bin first.");
          expect(listed.count).toBe(1);
        }),
      ),
    );
  });
});

describe.skipIf(process.platform !== "linux")("a lazy machine's copy at its cap", () => {
  it("lets the file asked for longest ago go when shared_get brings another, and doesn't bring it back", async () => {
    await run(
      Effect.scoped(
        Effect.gen(function* () {
          const shared = sharedOnHost(join(dir, "machine"), { lazy: true });
          const folders = yield* makeSharedFolders(
            join(dir, "data"),
            { get: (id) => Effect.succeed({ id, shared } as unknown as WorkerHost) },
            "1 hour",
            { round: "10 seconds", firstCopy: "10 seconds", capBytes: BIG.length * 2 + 10 },
          );
          const tools = sharedFolderTools(store, folders, "20 millis", "5 seconds");
          const get = (path: string) =>
            tools
              .find((tool) => tool.descriptor.name === "shared_get")!
              .handle(THREAD, { paths: [path] }, {});
          const own = (yield* folders.folderOf(WS))!;
          for (const path of ["one.bin", "two.bin", "three.bin"])
            yield* Effect.promise(async () => {
              await put(own, path, `${BIG}${path}`);
              await utimes(join(own, path), 1_700_000_000, 1_700_000_000);
            });
          const mirror = (yield* folders.forSession(thread))!;
          yield* get("one.bin");
          yield* Effect.sleep("5 millis");
          yield* get("two.bin");
          yield* Effect.sleep("5 millis");
          expect(yield* get("three.bin")).toMatchObject({ files: [{ here: true }] });
          const places = (yield* folders.placesOf(thread))!;
          yield* places.inStep;
          expect(yield* Effect.promise(() => exists(mirror, "one.bin"))).toBe(false);
          expect(yield* Effect.promise(() => exists(mirror, standInName("one.bin")))).toBe(true);
          expect(yield* Effect.promise(() => text(mirror, "three.bin"))).toBe(`${BIG}three.bin`);
          yield* places.inStep;
          expect(yield* Effect.promise(() => exists(mirror, "one.bin"))).toBe(false);
          expect(yield* Effect.promise(() => text(own, "one.bin"))).toBe(`${BIG}one.bin`);
        }),
      ),
    );
  });
});

describe("a write over a stand-in", () => {
  it("goes up as the file, and the round names it with the version it replaced", async () => {
    const { server, round, first } = await setUp(["a.png"]);
    await appendFile(join(dir, "host", "a.png"), "a line");
    const done = await round(first.base);
    expect(await text(server.root, "a.png")).toBe("a line");
    expect(done.replacedUnseen).toEqual([{ path: "a.png", replaced: sha(`${BIG}a.png`) }]);
    expect((await round(done.base)).replacedUnseen).toEqual([]);
  });

  it("isn't named when the machine fetched the file first", async () => {
    const { server, host, round, first } = await setUp(["a.png"]);
    const fetched = await run(
      syncRound(
        server,
        { ...host, placeStandIns: () => Effect.succeed([]) },
        first.base,
        undefined,
        {
          lazy: { pinned: new Set(["a.png"]) },
        },
      ),
    );
    await appendFile(join(dir, "host", "a.png"), " and a line");
    const done = await round(fetched.base);
    expect(await text(server.root, "a.png")).toBe(`${BIG}a.png and a line`);
    expect(done.replacedUnseen).toEqual([]);
  });
});
