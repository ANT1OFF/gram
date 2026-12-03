import * as Effect from "effect/Effect";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHARED_LAZY_SMALL_BYTES } from "./lazy.ts";
import { standInName } from "./stand-in.ts";
import { type SharedStandInTree, withStandIns } from "./stand-in-tree.ts";
import { NO_BASE, type SharedBase, type SharedSide, syncRound } from "./sync.ts";
import { sharedTree, type SharedTree } from "./tree.ts";

// A lazy machine's copy past its cap: unchanged files go back to stand-ins, those asked for longest
// ago first, and an edit the machine hasn't sent is never lost to it.

let dir: string;
let server: SharedTree;
let host: SharedStandInTree;

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const BIG = "x".repeat(SHARED_LAZY_SMALL_BYTES + 1);
const CAP = BIG.length * 3 + 100;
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

const lazySide = (before: () => Promise<void> = async () => {}): SharedSide => ({
  ...host,
  placeStandIns: (standIns) =>
    Effect.promise(before).pipe(
      Effect.andThen(
        Effect.forEach(standIns, ({ ifMatch, evict, ...standIn }) =>
          (evict === true ? host.evict : host.placeStandIn)(standIn, ifMatch).pipe(
            Effect.map(({ placed }) => placed),
          ),
        ),
      ),
    ),
});
const lazyRound = (
  base: SharedBase,
  askedAt: ReadonlyMap<string, number> = new Map(),
  side: SharedSide = lazySide(),
) =>
  run(
    syncRound(server, side, base, undefined, {
      lazy: { pinned: new Set(askedAt.keys()), askedAt, capBytes: CAP },
    }),
  );

const FILES = ["a.bin", "b.bin", "c.bin", "d.bin", "e.bin"];
const LONG_AGO = 1_700_000_000;

const fullMirrorOfFive = async () => {
  for (const path of FILES) await put(server.root, path, `${BIG}${path}`, LONG_AGO);
  return run(syncRound(server, host, NO_BASE));
};

const editAll = async () => {
  for (const path of FILES) await writeFile(join(host.root, path), `${BIG}${path} edited`);
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-lazy-evict-"));
  server = sharedTree(join(dir, "server"));
  host = withStandIns(sharedTree(join(dir, "host")));
  await run(host.open);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe.skipIf(process.platform !== "linux")("a lazy copy past its cap", () => {
  it("turns the files asked for longest ago back into stand-ins until it is within its cap", async () => {
    const full = await fullMirrorOfFive();
    const askedAt = new Map([
      ["a.bin", 5],
      ["b.bin", 1],
      ["c.bin", 4],
      ["d.bin", 2],
      ["e.bin", 3],
    ]);
    const done = await lazyRound(full.base, askedAt);
    expect(done.evicted.toSorted()).toEqual(["b.bin", "d.bin"]);
    for (const path of ["b.bin", "d.bin"]) {
      expect(await exists(host.root, path)).toBe(false);
      expect(await exists(host.root, standInName(path))).toBe(true);
    }
    for (const path of ["a.bin", "c.bin", "e.bin"])
      expect(await text(host.root, path)).toBe(`${BIG}${path}`);
    for (const path of FILES) expect(await text(server.root, path)).toBe(`${BIG}${path}`);
    expect(done.deleted).toBe(0);
    expect(done.base.files).toEqual(full.base.files);
    const again = await lazyRound(
      done.base,
      new Map([...askedAt].filter(([p]) => !done.evicted.includes(p))),
    );
    expect(again.copied + again.deleted + again.evicted.length).toBe(0);
  });

  it("never evicts a file the machine changed: it goes up instead", async () => {
    const full = await fullMirrorOfFive();
    await put(host.root, "a.bin", `${BIG}edited`);
    const done = await lazyRound(full.base);
    expect(done.evicted).not.toContain("a.bin");
    expect(await text(server.root, "a.bin")).toBe(`${BIG}edited`);
    expect(await text(host.root, "a.bin")).toBe(`${BIG}edited`);
  });

  it("keeps a file edited after the round listed it, and takes its stand-in away again", async () => {
    const full = await fullMirrorOfFive();
    const done = await lazyRound(full.base, new Map(), lazySide(editAll));
    expect(done.evicted).toEqual([]);
    for (const path of FILES) {
      expect(await text(host.root, path)).toBe(`${BIG}${path} edited`);
      expect(await exists(host.root, standInName(path))).toBe(false);
    }
    await lazyRound(done.base);
    for (const path of FILES) expect(await text(server.root, path)).toBe(`${BIG}${path} edited`);
  });

  it("never evicts the small files it is sent at once", async () => {
    for (let n = 0; n < 4; n += 1) await put(server.root, `notes/${n}.md`, "n".repeat(1000));
    const full = await fullMirrorOfFive();
    const done = await lazyRound(full.base);
    expect(done.evicted.some((path) => path.startsWith("notes/"))).toBe(false);
    expect(done.evicted).toHaveLength(3);
    for (let n = 0; n < 4; n += 1) expect(await exists(host.root, `notes/${n}.md`)).toBe(true);
  });
});
