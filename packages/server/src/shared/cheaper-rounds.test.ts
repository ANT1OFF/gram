// Rounds that cost less: a running byte count in place of a walk per file, hashes kept across a
// restart, and copies side by side, each with the guards a round had one file at a time.
import { createHash } from "node:crypto";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHARED_ABSENT } from "@gram/contracts/server";
import { sharedFolderGrew } from "./room.ts";
import { NO_BASE, SHARED_COPIES_AT_ONCE, type SharedSide, syncRound } from "./sync.ts";
import { sharedTree, type SharedTree, type SharedWrite } from "./tree.ts";

let dir: string;
const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

const put = async (root: string, path: string, text: string, mtimeSeconds?: number) => {
  const file = join(root, path);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text);
  if (mtimeSeconds !== undefined) await utimes(file, mtimeSeconds, mtimeSeconds);
};

/** A part of `text` as a write of the whole file `path` sends it. */
const part = (path: string, text: string, from: number, to: number): SharedWrite => ({
  path,
  offset: from,
  data: Buffer.from(text.slice(from, to)).toString("base64"),
  size: text.length,
  mtimeMs: 1_700_000_000_000,
  sha256: sha(text),
  ifMatch: SHARED_ABSENT,
});

/** Bytes of the files `tree` lists, which is what its copy holds. */
const bytesListed = async (tree: SharedTree) =>
  (await run(tree.list)).entries.reduce((sum, e) => sum + e.size, 0);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-cheaper-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("a shared tree's room, with files coming in side by side", () => {
  it("counts a file on its way in, so a second can't take the room it is about to fill", async () => {
    const small = sharedTree(join(dir, "small"), 10);
    await run(small.open);
    await run(small.list);
    // a.txt's first half is in; its whole six bytes are counted, so b.txt's six don't fit.
    await run(small.write(part("a.txt", "aaaaaa", 0, 3)));
    await expect(run(small.write(part("b.txt", "bbbbbb", 0, 3)))).rejects.toThrow(/is full/);
    expect(await run(small.write(part("a.txt", "aaaaaa", 3, 6)))).toEqual({ placed: true });
    await expect(run(small.write(part("b.txt", "bbbbbb", 0, 3)))).rejects.toThrow(/is full/);
    expect(await bytesListed(small)).toBe(6);
  });

  it("takes in nothing past the folder's room when copies run at once", async () => {
    const room = 250 * 1024;
    const small = sharedTree(join(dir, "small"), room);
    const host = sharedTree(join(dir, "host"));
    await run(small.open);
    // Four files of 100 KiB, which go side by side: two fit.
    for (let n = 0; n < 4; n += 1) await put(host.root, `f-${n}.bin`, String(n).repeat(100 * 1024));
    const done = await run(syncRound(small, host, NO_BASE));
    expect(done).toMatchObject({ copied: 2, deferred: 2 });
    expect(await bytesListed(small)).toBeLessThanOrEqual(room);
  });

  it("counts the trash toward the room until making room empties it", async () => {
    const small = sharedTree(join(dir, "small"), 10);
    await put(small.root, "old.txt", "oooooooo");
    const [old] = (await run(small.list)).entries;
    await run(small.remove("old.txt", old!.sha256));
    // The trash still holds old.txt's eight bytes; making room empties it.
    expect(await run(small.write(part("new.txt", "nnnnnnnn", 0, 8)))).toEqual({ placed: true });
    await expect(run(small.write(part("more.txt", "mmm", 0, 3)))).rejects.toThrow(/is full/);
  });

  it("counts what another writer put in the folder since it was listed", async () => {
    const small = sharedTree(join(dir, "small"), 10);
    await run(small.open);
    await run(small.list);
    // A mock brought from another machine lands without the tree, holding the folder's lock.
    await put(small.root, "attachments/page.html", "pppppppp");
    sharedFolderGrew(small.root, 8);
    await expect(run(small.write(part("a.txt", "aaaaaa", 0, 6)))).rejects.toThrow(/is full/);
  });
});

describe("a shared tree's hashes after a restart", () => {
  it("trusts a kept hash only while the file's size and time are what they were", async () => {
    const root = join(dir, "kept");
    await put(root, "same.txt", "one", 1_700_000_000);
    await put(root, "retimed.txt", "one", 1_700_000_000);
    await put(root, "resized.txt", "one", 1_700_000_000);
    await run(sharedTree(root).list);
    // Changed behind the tree's back: the same size and time, a new time, a new size.
    await put(root, "same.txt", "two", 1_700_000_000);
    await put(root, "retimed.txt", "two", 1_700_000_100);
    await put(root, "resized.txt", "three", 1_700_000_000);
    const after = new Map(
      (await run(sharedTree(root).list)).entries.map((e) => [e.path, e.sha256]),
    );
    // Kept across the restart, so not read again: what shows the hashes outlived the tree.
    expect(after.get("same.txt")).toBe(sha("one"));
    expect(after.get("retimed.txt")).toBe(sha("two"));
    expect(after.get("resized.txt")).toBe(sha("three"));
  });

  it("reads every file again when the kept hashes are not Gram's", async () => {
    const root = join(dir, "kept");
    await put(root, "a.txt", "real", 1_700_000_000);
    await run(sharedTree(root).list);
    const kept = join(root, ".gram-hashes");
    const forged = JSON.parse(await readFile(kept, "utf8")) as { files: unknown[][] };
    forged.files = forged.files.map(([path, size, time]) => [path, size, time, "not a hash"]);
    await writeFile(kept, JSON.stringify(forged));
    const [entry] = (await run(sharedTree(root).list)).entries;
    expect(entry).toMatchObject({ path: "a.txt", sha256: sha("real") });
  });
});

describe("a round with copies side by side", () => {
  it("keeps the old record for a copy that didn't land, and for those it never started", async () => {
    const server = sharedTree(join(dir, "server"));
    const host = sharedTree(join(dir, "host"));
    const names = Array.from({ length: 6 }, (_, n) => `frames/f-${n}.bin`);
    for (const path of names) await put(server.root, path, `${path} `.repeat(8 * 1024));
    const first = await run(syncRound(server, host, NO_BASE));
    expect(first.copied).toBe(6);
    // Every file changes; the newest (f-5) goes first, and f-4's write fails where it lands.
    for (const [n, path] of names.entries())
      await put(server.root, path, `${path} changed `.repeat(8 * 1024), 1_800_000_000 + n);
    let inFlight = 0;
    let mostAtOnce = 0;
    // The first writes wait until all that may run at once are under way; a round that ran fewer
    // gives up waiting and fails on the count below.
    const allIn = await run(Deferred.make<void>());
    const failing: SharedSide = {
      ...host,
      write: (write) =>
        Effect.gen(function* () {
          inFlight += 1;
          mostAtOnce = Math.max(mostAtOnce, inFlight);
          if (inFlight === SHARED_COPIES_AT_ONCE) yield* Deferred.succeed(allIn, undefined);
          yield* Deferred.await(allIn).pipe(Effect.timeoutOption("2 seconds"));
          inFlight -= 1;
          if (write.path === "frames/f-4.bin") return yield* Effect.fail("disk error");
          return yield* host.write(write);
        }),
    };
    const done = await run(
      syncRound(server, failing, first.base, { steps: 4, within: "1 minute" }),
    );
    expect(done).toMatchObject({ copied: 3, deferred: 1, left: 2, cut: true });
    expect(mostAtOnce).toBe(SHARED_COPIES_AT_ONCE);
    const onServer = new Map((await run(server.list)).entries.map((e) => [e.path, e.sha256]));
    for (const path of ["frames/f-5.bin", "frames/f-3.bin", "frames/f-2.bin"])
      expect(done.base.files[path], path).toBe(onServer.get(path));
    for (const path of ["frames/f-4.bin", "frames/f-1.bin", "frames/f-0.bin"])
      expect(done.base.files[path], path).toBe(first.base.files[path]);
    const again = await run(syncRound(server, host, done.base));
    expect(again).toMatchObject({ copied: 3, deleted: 0, deferred: 0 });
  });
});
