import * as Effect from "effect/Effect";
import { appendFile, mkdtemp, open, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { moveUnlessTaken } from "./held-files.ts";
import { SHARED_LAZY_SMALL_BYTES } from "./lazy.ts";
import { standInName } from "./stand-in.ts";
import {
  type SharedStandInLink,
  type SharedStandInTree,
  standInsLinkedBy,
} from "./stand-in-tree.ts";
import { NO_BASE, type SharedBase, type SharedSide, syncRound } from "./sync.ts";
import { sharedTree, type SharedTree } from "./tree.ts";

// Eviction against what else happens to the file: a handle held open on it, a write between its
// hash and its taking, and a put-back that fails. After each, the path holds the file or a valid
// stand-in, and no byte the machine hasn't sent is lost.

let dir: string;
let server: SharedTree;

const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const BIG = "x".repeat(SHARED_LAZY_SMALL_BYTES + 1);
const LONG_AGO = 1_700_000_000;
const exists = (root: string, path: string) =>
  stat(join(root, path)).then(
    () => true,
    () => false,
  );
const text = (root: string, path: string) => readFile(join(root, path), "utf8");

const machine = (link: SharedStandInLink = moveUnlessTaken) => {
  const host = standInsLinkedBy(sharedTree(join(dir, "host")), link);
  const side: SharedSide = {
    ...host,
    placeStandIns: (standIns) =>
      Effect.forEach(standIns, ({ ifMatch, evict, ...standIn }) =>
        (evict === true ? host.evict : host.placeStandIn)(standIn, ifMatch).pipe(
          Effect.map(({ placed }) => placed),
          Effect.orElseSucceed(() => false),
        ),
      ),
  };
  const round = (base: SharedBase, capBytes = BIG.length + 100) =>
    run(syncRound(server, side, base, undefined, { lazy: { pinned: new Set(), capBytes } }));
  return { host, round };
};

const twoFilesMirrored = async (host: SharedStandInTree) => {
  for (const path of ["a.bin", "b.bin"]) {
    await writeFile(join(server.root, path), `${BIG}${path}`);
    await utimes(join(server.root, path), LONG_AGO, LONG_AGO);
  }
  await run(host.open);
  return run(syncRound(server, host, NO_BASE));
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-evict-races-"));
  server = sharedTree(join(dir, "server"));
  await run(server.open);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe.skipIf(process.platform !== "linux")(
  "eviction against what else happens to the file",
  () => {
    it("never evicts a file a process holds open, and what is written through it goes up", async () => {
      const { host, round } = machine();
      const full = await twoFilesMirrored(host);
      const handles = await Promise.all(
        ["a.bin", "b.bin"].map((path) => open(join(host.root, path), "a")),
      );
      try {
        const done = await round(full.base);
        expect(done.evicted).toEqual([]);
        await handles[0]!.write("written later");
      } finally {
        await Promise.all(handles.map((handle) => handle.close()));
      }
      const after = await round(full.base, 10 * BIG.length);
      expect(after.deleted).toBe(0);
      expect(await text(server.root, "a.bin")).toBe(`${BIG}a.binwritten later`);
    });

    it("puts back a file written between its hash and its taking, with the write, and sends it up", async () => {
      let first = true;
      const { host, round } = machine(async (from, to) => {
        if (first && to.endsWith(".gram-remote")) {
          first = false;
          await appendFile(join(dir, "host", "a.bin"), " and more");
        }
        return moveUnlessTaken(from, to);
      });
      const full = await twoFilesMirrored(host);
      await utimes(join(dir, "host", "a.bin"), LONG_AGO, LONG_AGO);
      const done = await round(full.base);
      expect(done.deleted).toBe(0);
      expect(await text(host.root, "a.bin")).toContain(" and more");
      expect(await exists(host.root, standInName("a.bin"))).toBe(false);
      await round(done.base, 10 * BIG.length);
      expect(await text(server.root, "a.bin")).toBe(`${BIG}a.bin and more`);
    });

    it("keeps the stand-in when the changed file can't be put back, and the next listing puts it back", async () => {
      let calls = 0;
      const { host, round } = machine(async (from, to) => {
        calls += 1;
        if (calls === 1) {
          const linked = await moveUnlessTaken(from, to);
          await appendFile(join(dir, "host", "a.bin"), " and more");
          return linked;
        }
        if (calls === 2)
          throw Object.assign(new Error("synthetic: the disk failed"), { code: "EIO" });
        return moveUnlessTaken(from, to);
      });
      const full = await twoFilesMirrored(host);
      await utimes(join(dir, "host", "a.bin"), LONG_AGO, LONG_AGO);
      const done = await round(full.base);
      expect(done.deleted).toBe(0);
      expect(await text(server.root, "a.bin")).toBe(`${BIG}a.bin`);
      expect(await exists(host.root, standInName("a.bin"))).toBe(true);
      expect(await exists(host.root, "a.bin")).toBe(false);
      const listing = await run(host.list);
      expect(listing.entries.find((entry) => entry.path === "a.bin")?.remote).toBeUndefined();
      const after = await round(done.base, 10 * BIG.length);
      expect(after.deleted).toBe(0);
      expect(await text(host.root, "a.bin")).toContain(" and more");
      await round(after.base, 10 * BIG.length);
      expect(await text(server.root, "a.bin")).toBe(`${BIG}a.bin and more`);
      expect(await exists(host.root, standInName("a.bin"))).toBe(false);
    });

    it("never evicts a file written lately", async () => {
      const { host, round } = machine();
      const full = await twoFilesMirrored(host);
      const now = Date.now() / 1000;
      for (const path of ["a.bin", "b.bin"]) await utimes(join(host.root, path), now, now);
      const done = await round(full.base);
      expect(done.evicted).toEqual([]);
      expect(await exists(host.root, "a.bin")).toBe(true);
    });
  },
);

const sameSizeEdit = async (file: string) => {
  const was = await stat(file);
  const handle = await open(file, "r+");
  try {
    await handle.write("EDITED", 0);
  } finally {
    await handle.close();
  }
  await utimes(file, was.atime, was.mtime);
};

describe.skipIf(process.platform !== "linux")("an edit that keeps a file's size and time", () => {
  it("made after the hash and before the take is kept on the machine, not evicted", async () => {
    let first = true;
    const { host, round } = machine(async (from, to) => {
      if (first && to.endsWith(".gram-remote")) {
        first = false;
        await sameSizeEdit(join(dir, "host", "a.bin"));
      }
      return moveUnlessTaken(from, to);
    });
    const full = await twoFilesMirrored(host);
    await utimes(join(dir, "host", "a.bin"), LONG_AGO, LONG_AGO);
    const done = await round(full.base);
    expect(done.evicted).not.toContain("a.bin");
    expect(await text(host.root, "a.bin")).toMatch(/^EDITED/);
    expect(await exists(host.root, standInName("a.bin"))).toBe(false);
  });

  it("made after the take and before the check is kept on the machine, not evicted", async () => {
    let first = true;
    const host = standInsLinkedBy(sharedTree(join(dir, "host")), moveUnlessTaken, async (held) => {
      if (!first) return;
      first = false;
      await sameSizeEdit(held);
    });
    const side: SharedSide = {
      ...host,
      placeStandIns: (standIns) =>
        Effect.forEach(standIns, ({ ifMatch, evict, ...standIn }) =>
          (evict === true ? host.evict : host.placeStandIn)(standIn, ifMatch).pipe(
            Effect.map(({ placed }) => placed),
            Effect.orElseSucceed(() => false),
          ),
        ),
    };
    const full = await twoFilesMirrored(host);
    await utimes(join(dir, "host", "a.bin"), LONG_AGO, LONG_AGO);
    const lazy = (base: SharedBase, capBytes: number) =>
      run(syncRound(server, side, base, undefined, { lazy: { pinned: new Set(), capBytes } }));
    const done = await lazy(full.base, BIG.length + 100);
    const edited = (await text(host.root, "a.bin").catch(() => "")).startsWith("EDITED");
    const other = (await text(host.root, "b.bin").catch(() => "")).startsWith("EDITED");
    expect(edited || other).toBe(true);
    expect(done.deleted).toBe(0);
    expect(done.evicted).toEqual([]);
  });
});
