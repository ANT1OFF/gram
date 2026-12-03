import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import type { SharedEntry, SharedListing } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkerHost } from "../host/worker-host.ts";
import { sharedOnHost } from "./host-shared.ts";
import { lazyBodies, SHARED_LAZY_SMALL_BYTES, SHARED_LAZY_SMALL_TOTAL } from "./lazy.ts";
import { makeSharedFolders } from "./shared-folders.ts";
import { standInName } from "./stand-in.ts";
import { type SharedStandInTree, withStandIns } from "./stand-in-tree.ts";
import { NO_BASE, type SharedBase, type SharedSide, syncRound } from "./sync.ts";
import { sharedTree, type SharedTree } from "./tree.ts";

// A round with a machine that keeps a lazy copy: small and held files come as bodies, the rest as
// stand-ins, and nothing a stand-in stands for is ever lost or overwritten by it.

let dir: string;
let server: SharedTree;
let host: SharedStandInTree;

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const put = async (root: string, path: string, text: string, mtimeSeconds?: number) => {
  const file = join(root, ...path.split("/"));
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text);
  if (mtimeSeconds !== undefined) await utimes(file, mtimeSeconds, mtimeSeconds);
};
const exists = (root: string, path: string) =>
  stat(join(root, ...path.split("/"))).then(
    () => true,
    () => false,
  );
const text = (root: string, path: string) => readFile(join(root, ...path.split("/")), "utf8");
const BIG = "x".repeat(SHARED_LAZY_SMALL_BYTES + 1);

const lazySide = (
  tree: SharedStandInTree,
  before: () => Promise<void> = async () => {},
): SharedSide => ({
  ...tree,
  placeStandIns: (standIns) =>
    Effect.promise(before).pipe(
      Effect.andThen(
        Effect.forEach(standIns, ({ ifMatch, ...standIn }) =>
          tree.placeStandIn(standIn, ifMatch).pipe(Effect.map(({ placed }) => placed)),
        ),
      ),
    ),
});
const lazyRound = (base: SharedBase, side: SharedSide = lazySide(host)) =>
  run(syncRound(server, side, base, undefined, { lazy: { pinned: new Set() } }));
const fullRound = (base: SharedBase) => run(syncRound(server, host, base));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-lazy-rounds-"));
  server = sharedTree(join(dir, "server"));
  host = withStandIns(sharedTree(join(dir, "host")));
  await run(server.open);
  await run(host.open);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("a lazy round", () => {
  it("brings small files and stand-ins for large ones, then has nothing left to do", async () => {
    await put(server.root, "notes/plan.md", "plan");
    await put(server.root, "frames/1.png", BIG);
    const first = await lazyRound(NO_BASE);
    expect(await text(host.root, "notes/plan.md")).toBe("plan");
    expect(await exists(host.root, "frames/1.png")).toBe(false);
    expect(await exists(host.root, standInName("frames/1.png"))).toBe(true);
    expect(first.copied).toBe(1);
    expect(first.remote).toEqual(["frames/1.png"]);
    expect(first.base.files).toEqual({ "notes/plan.md": sha("plan"), "frames/1.png": sha(BIG) });
    const again = await lazyRound(first.base);
    expect(again.copied + again.deleted + again.deferred + again.left).toBe(0);
    expect(again.remote).toEqual(["frames/1.png"]);
  });

  it("keeps a full mirror's bodies as they are, downloading nothing again", async () => {
    await put(server.root, "frames/1.png", BIG);
    const full = await fullRound(NO_BASE);
    expect(await text(host.root, "frames/1.png")).toBe(BIG);
    const lazy = await lazyRound(full.base);
    expect(lazy.copied + lazy.deleted + lazy.left).toBe(0);
    expect(await text(host.root, "frames/1.png")).toBe(BIG);
    await put(server.root, "frames/1.png", `${BIG}y`);
    await lazyRound(lazy.base);
    expect(await text(host.root, "frames/1.png")).toBe(`${BIG}y`);
  });

  it("moves a stand-in on to the control plane's new version, never over a file", async () => {
    await put(server.root, "f.png", BIG, 1_700_000_000);
    const first = await lazyRound(NO_BASE);
    await put(server.root, "f.png", `${BIG}2`, 1_700_000_100);
    const second = await lazyRound(first.base);
    const listing = await run(host.list);
    expect(listing.entries).toEqual([expect.objectContaining({ path: "f.png", remote: true })]);
    expect(listing.entries[0]!.sha256).toBe(sha(`${BIG}2`));
    expect(second.base.files["f.png"]).toBe(sha(`${BIG}2`));
  });

  it("takes an agent's delete of a stand-in as a delete of that version, and of no other", async () => {
    await put(server.root, "a.png", BIG);
    await put(server.root, "b.png", BIG);
    const first = await lazyRound(NO_BASE);
    await rm(join(host.root, standInName("a.png")));
    await rm(join(host.root, standInName("b.png")));
    await put(server.root, "b.png", `${BIG}new`);
    const held = await lazyRound(first.base);
    expect(held.deleted).toBe(0);
    const second = await lazyRound(held.base);
    expect(await exists(server.root, "a.png")).toBe(false);
    expect(await text(server.root, "b.png")).toBe(`${BIG}new`);
    expect(second.remote).toEqual(["b.png"]);
  });

  it("sends up a file an agent wrote at a stand-in's path, as an edit, and drops the stand-in", async () => {
    await put(server.root, "a.png", BIG);
    const first = await lazyRound(NO_BASE);
    await put(host.root, "a.png", "mine now");
    await lazyRound(first.base);
    expect(await text(server.root, "a.png")).toBe("mine now");
    expect(await exists(host.root, standInName("a.png"))).toBe(false);
  });

  it("leaves a file whose stand-in an agent edited alone on both sides", async () => {
    await put(server.root, "a.png", BIG);
    const first = await lazyRound(NO_BASE);
    await writeFile(join(host.root, standInName("a.png")), "I edited this");
    const second = await lazyRound(first.base);
    expect(await text(server.root, "a.png")).toBe(BIG);
    expect(second.copied + second.deleted).toBe(0);
  });

  it("refuses a sweep of stand-ins that looks like a lost folder, and puts them back", async () => {
    for (let n = 0; n < 40; n += 1) await put(server.root, `frames/${n}.png`, `${BIG}${n}`);
    const first = await lazyRound(NO_BASE);
    await rm(join(host.root, "frames"), { recursive: true });
    const held = await lazyRound(first.base);
    expect(held.deleted + held.refused.length).toBe(0);
    const second = await lazyRound(held.base);
    expect(second.refused.map((refusal) => refusal.on)).toEqual(["server"]);
    expect((await readdir(join(server.root, "frames"))).length).toBe(40);
    expect((await readdir(join(host.root, "frames"))).length).toBe(40);
    expect(second.remote).toHaveLength(40);
  });

  it("refuses a stand-in where an agent wrote the file meanwhile, and sends the file up next", async () => {
    await put(server.root, "a.png", BIG);
    const racing = lazySide(host, () => put(host.root, "a.png", "written meanwhile"));
    const first = await lazyRound(NO_BASE, racing);
    expect(first.deferred).toBe(1);
    expect(first.base.files["a.png"]).toBeUndefined();
    expect(await exists(host.root, standInName("a.png"))).toBe(false);
    await lazyRound(first.base);
    expect(await text(server.root, "a.png")).toBe("written meanwhile");
  });

  it("agrees on nothing for stand-ins a failing machine didn't place, and places them next", async () => {
    await put(server.root, "a.png", BIG);
    const failing: SharedSide = {
      ...host,
      placeStandIns: () =>
        Effect.fail(new HostUnavailable({ hostId: HostId.make("m"), message: "gone" })),
    };
    const first = await lazyRound(NO_BASE, failing);
    expect(first.base.files).toEqual({});
    expect(await exists(server.root, "a.png")).toBe(true);
    const second = await lazyRound(first.base);
    expect(second.remote).toEqual(["a.png"]);
  });

  it("brings the bodies down over its stand-ins once the machine keeps a full copy again", async () => {
    await put(server.root, "a.png", BIG);
    const first = await lazyRound(NO_BASE);
    const full = await fullRound(first.base);
    expect(await text(host.root, "a.png")).toBe(BIG);
    expect(await exists(host.root, standInName("a.png"))).toBe(false);
    expect(full.remote).toEqual([]);
  });

  it("shares a folder with a full machine, each getting its own kind of copy", async () => {
    const other = sharedTree(join(dir, "full"));
    await put(server.root, "a.png", BIG);
    const lazyBase = await lazyRound(NO_BASE);
    const fullBase = await run(syncRound(server, other, NO_BASE));
    await put(other.root, "a.png", `${BIG}edit`);
    await run(syncRound(server, other, fullBase.base));
    await lazyRound(lazyBase.base);
    expect(await text(server.root, "a.png")).toBe(`${BIG}edit`);
    expect(await text(other.root, "a.png")).toBe(`${BIG}edit`);
    expect((await run(host.list)).entries[0]).toMatchObject({
      sha256: sha(`${BIG}edit`),
      remote: true,
    });
    expect(await readdir(other.root)).not.toContain(standInName("a.png"));
  });

  it("places no stand-in in a stop's last round, which only sends up", async () => {
    await put(server.root, "a.png", BIG);
    await put(host.root, "mine.md", "up");
    const done = await run(
      syncRound(
        server,
        lazySide(host),
        NO_BASE,
        { steps: 100, within: "1 minute" },
        {
          upOnly: true,
          lazy: { pinned: new Set() },
        },
      ),
    );
    expect(await text(server.root, "mine.md")).toBe("up");
    expect(await exists(host.root, standInName("a.png"))).toBe(false);
    expect(done.left).toBe(1);
  });
});

const entryOf = (path: string, size: number, mtimeMs: number, remote = false): SharedEntry => ({
  path,
  size,
  mtimeMs,
  sha256: sha(path),
  ...(remote ? { remote: true as const } : {}),
});
const listingOf = (entries: ReadonlyArray<SharedEntry>): SharedListing => ({
  entries,
  held: [],
  complete: true,
});

describe("what a lazy machine gets bodies for", () => {
  it("is the small files newest first within their total, the bodies it holds and the pinned ones", () => {
    const share = SHARED_LAZY_SMALL_BYTES;
    const count = SHARED_LAZY_SMALL_TOTAL / share + 2;
    const small = Array.from({ length: count }, (_, n) => entryOf(`s/${n}`, share, n));
    const bodies = lazyBodies(
      listingOf([...small, entryOf("big", share + 1, 999), entryOf("held", share * 4, 1)]),
      listingOf([entryOf("held", share * 4, 1), entryOf("s/0", share, 0, true)]),
      { pinned: new Set(["pinned"]) },
    );
    expect(bodies.has("big")).toBe(false);
    expect(bodies.has("held")).toBe(true);
    expect(bodies.has("pinned")).toBe(true);
    expect(bodies.has(`s/${count - 1}`)).toBe(true);
    expect(bodies.has("s/1")).toBe(false);
    expect(bodies.has("s/0")).toBe(false);
  });

  it("brings the body of a file whose stand-in's name would be too long to hold", () => {
    const long = `d/${"n".repeat(250)}`;
    const bodies = lazyBodies(
      listingOf([entryOf(long, SHARED_LAZY_SMALL_BYTES * 8, 1)]),
      listingOf([]),
      {
        pinned: new Set(),
      },
    );
    expect(bodies.has(long)).toBe(true);
  });
});

describe("a lazy machine through the shared folders", () => {
  const MACHINE = HostId.make("machine-1");
  const WS = WorkspaceId.make("ws-1");
  const thread = {
    id: ThreadId.make("t-1"),
    workspaceId: WS,
    checkout: { path: "/work", hostId: MACHINE },
  } as unknown as Thread;

  it("never says a file is here while the machine holds its stand-in", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const shared = sharedOnHost(join(dir, "machine"), { lazy: true });
          const folders = yield* makeSharedFolders(
            join(dir, "data"),
            { get: (id) => Effect.succeed({ id, shared } as unknown as WorkerHost) },
            "1 hour",
            { round: "10 seconds", firstCopy: "10 seconds" },
          );
          const own = (yield* folders.folderOf(WS))!;
          yield* Effect.promise(() => put(own, "big.png", BIG));
          yield* Effect.promise(() => put(own, "small.md", "small"));
          const mirror = (yield* folders.forSession(thread))!;
          expect(yield* Effect.promise(() => exists(mirror, standInName("big.png")))).toBe(true);
          expect(yield* folders.arrival(thread, "big.png")).toMatchObject({ there: false });
          expect(yield* folders.arrival(thread, "small.md")).toMatchObject({ there: true });
        }),
      ),
    );
  });
});
