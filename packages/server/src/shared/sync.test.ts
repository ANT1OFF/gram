import { isSharedPath, SHARED_ABSENT, SHARED_FILES_MAX } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  NO_BASE,
  planRound,
  SHARED_DELETE_FREE,
  SHARED_ROUND_BUDGET,
  type SharedBase,
  type SharedRound,
  type SharedSide,
  syncRound,
  tooManyDeletes as tooMany,
} from "./sync.ts";
import { SHARED_TRASH_KEEP_MS, sharedTree, type SharedTree } from "./tree.ts";

let dir: string;
let server: SharedTree;
let host: SharedTree;

const side = (tree: SharedTree): SharedSide => tree;
const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const round = (base: SharedBase) => run(syncRound(side(server), side(host), base));
const cutAt = (steps: number) => (base: SharedBase) =>
  run(syncRound(side(server), side(host), base, { steps, within: "1 minute" }));
/** Rounds of `steps` each until one isn't cut, as the mirror loop runs them. */
const roundsOf = async (steps: number, base: SharedBase) => {
  const done: SharedRound[] = [];
  let last = base;
  for (let n = 0; n < 50; n += 1) {
    const one = await cutAt(steps)(last);
    done.push(one);
    last = one.base;
    if (!one.cut) break;
  }
  return done;
};

const put = async (root: string, path: string, text: string, mtimeSeconds?: number) => {
  const file = join(root, path);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text);
  if (mtimeSeconds !== undefined) await utimes(file, mtimeSeconds, mtimeSeconds);
};
const text = (root: string, path: string) => readFile(join(root, path), "utf8");
/** The paths in a folder's trash, whichever delete put each there. */
const trashed = async (root: string) => {
  const trash = join(root, ".gram-trash");
  const bins = await readdir(trash).catch(() => []);
  const paths: string[] = [];
  for (const bin of bins)
    for (const entry of await readdir(join(trash, bin), { recursive: true, withFileTypes: true }))
      if (entry.isFile())
        paths.push(join(entry.parentPath, entry.name).slice(join(trash, bin).length + 1));
  return paths.toSorted();
};

const exists = (root: string, path: string) =>
  stat(join(root, path)).then(
    () => true,
    () => false,
  );

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-"));
  server = sharedTree(join(dir, "server"));
  host = sharedTree(join(dir, "host"));
  await run(server.open);
  await run(host.open);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const agreeOn = async (count: number, folder = "frames") => {
  await put(server.root, "notes.md", "keep me");
  for (let n = 0; n < count; n += 1) await put(server.root, `${folder}/f-${n}.txt`, `f${n}`);
  const first = await round(NO_BASE);
  expect(first.copied).toBe((await run(server.list)).entries.length);
  return first;
};
const serverFiles = async () => (await run(server.list)).entries.length;
const agreed = (paths: ReadonlyArray<string>) => Object.fromEntries(paths.map((p) => [p, "h"]));
const many = (folder: string, count: number) =>
  Array.from({ length: count }, (_, n) => `${folder}/${n}.txt`);

describe("shared paths", () => {
  it("takes plain relative paths and refuses the rest", () => {
    expect(isSharedPath("notes/plan.md")).toBe(true);
    for (const bad of ["", "/abs", "a/../b", "./a", "a//b", ".gram-incoming/x", "a\\b", "con:"])
      expect(isSharedPath(bad), bad).toBe(false);
  });
});

describe("a sync round", () => {
  it("carries new files both ways, in folders, and agrees on them", async () => {
    await put(server.root, "notes/plan.md", "plan");
    await put(host.root, "data/out.csv", "a,b");
    const done = await round(NO_BASE);
    expect(done.copied).toBe(2);
    expect(await text(host.root, "notes/plan.md")).toBe("plan");
    expect(await text(server.root, "data/out.csv")).toBe("a,b");
    expect(Object.keys(done.base.files).toSorted()).toEqual(["data/out.csv", "notes/plan.md"]);
    const again = await round(done.base);
    expect(again.copied + again.deleted + again.deferred).toBe(0);
  });

  it("keeps the source's time, so the copy is seen as the same file", async () => {
    await put(host.root, "a.txt", "x", 1_700_000_000);
    await round(NO_BASE);
    expect((await stat(join(server.root, "a.txt"))).mtimeMs).toBe(1_700_000_000_000);
  });

  it("carries a change and a delete from the side that made it", async () => {
    await put(server.root, "a.txt", "one");
    await put(server.root, "b.txt", "keep");
    const first = await round(NO_BASE);
    await put(host.root, "a.txt", "two");
    await rm(join(server.root, "b.txt"));
    const second = await round(first.base);
    expect(await text(server.root, "a.txt")).toBe("two");
    expect(await exists(host.root, "b.txt")).toBe(false);
    expect(second.base.files["b.txt"]).toBeUndefined();
  });

  it("lets the later write win when both sides changed a file", async () => {
    await put(server.root, "a.txt", "base");
    const first = await round(NO_BASE);
    await put(server.root, "a.txt", "server", 1_800_000_000);
    await put(host.root, "a.txt", "host", 1_800_000_100);
    await round(first.base);
    expect(await text(server.root, "a.txt")).toBe("host");
    expect(await text(host.root, "a.txt")).toBe("host");
  });

  it("lets an edit beat a delete", async () => {
    await put(server.root, "a.txt", "base");
    const first = await round(NO_BASE);
    await rm(join(host.root, "a.txt"));
    await put(server.root, "a.txt", "edited");
    await round(first.base);
    expect(await text(host.root, "a.txt")).toBe("edited");
  });

  it("never follows a link, nor carries one", async () => {
    await mkdir(join(dir, "outside"));
    await symlink(join(dir, "outside"), join(host.root, "escape"));
    await put(server.root, "escape/x.txt", "nope");
    const done = await round(NO_BASE);
    expect(done.deferred).toBe(1);
    expect(await exists(join(dir, "outside"), "x.txt")).toBe(false);
    expect((await run(host.list)).entries).toEqual([]);
  });

  it("deletes nothing from a listing that was cut off", () => {
    const plan = planRound(
      { entries: [], held: [], complete: false },
      { entries: [{ path: "a", size: 1, mtimeMs: 1, sha256: "h" }], held: [], complete: true },
      { files: { a: "h" } },
    );
    expect(plan.steps).toEqual([]);
    expect(plan.settled).toEqual({ a: "h" });
    expect(SHARED_FILES_MAX).toBeGreaterThan(0);
  });

  it("leaves a held file alone on both sides", () => {
    const plan = planRound(
      { entries: [], held: ["big.bin"], complete: true },
      { entries: [], held: [], complete: true },
      { files: { "big.bin": "h" } },
    );
    expect(plan.steps).toEqual([]);
  });
});

describe("a shared tree's writes", () => {
  it("refuses a write when the file there changed since it was listed", async () => {
    await put(host.root, "a.txt", "theirs");
    await put(server.root, "a.txt", "mine");
    const listed = (await run(server.list)).entries[0]!;
    const read = await run(server.read("a.txt", 0, 1024));
    const placed = await run(
      host.write({
        path: "a.txt",
        offset: 0,
        data: read.data,
        size: listed.size,
        mtimeMs: listed.mtimeMs,
        sha256: listed.sha256,
        ifMatch: SHARED_ABSENT,
      }),
    );
    expect(placed.placed).toBe(false);
    expect(await text(host.root, "a.txt")).toBe("theirs");
  });

  it("writes a file in parts and puts it in place only at the end", async () => {
    const big = Buffer.alloc(9 * 2 ** 20, 7);
    await mkdir(server.root, { recursive: true });
    await writeFile(join(server.root, "big.bin"), big);
    const done = await round(NO_BASE);
    expect(done.copied).toBe(1);
    expect((await readFile(join(host.root, "big.bin"))).equals(big)).toBe(true);
    expect(await exists(host.root, ".gram-incoming")).toBe(true);
    expect((await run(host.list)).entries.map((e) => e.path)).toEqual(["big.bin"]);
  });
  it("takes in nothing past the folder's room, so a machine can't fill this disk", async () => {
    // A copy with 10 bytes of room: the machine's two 6-byte files can't both come in.
    const small = sharedTree(join(dir, "small"), 10);
    await run(small.open);
    await put(host.root, "a.txt", "aaaaaa");
    await put(host.root, "b.txt", "bbbbbb");
    const done = await run(syncRound(side(small), side(host), NO_BASE));
    expect(done).toMatchObject({ copied: 1, deferred: 1 });
    expect((await run(small.list)).entries).toHaveLength(1);
    // Replacing a file there counts the room it gives back.
    const [kept] = (await run(small.list)).entries;
    await put(host.root, kept!.path, "cccccccc", 4_000_000_000);
    const again = await run(syncRound(side(small), side(host), done.base));
    expect(again.copied).toBe(1);
    expect(await text(small.root, kept!.path)).toBe("cccccccc");
  });
});

describe("a mirror that lost its files", () => {
  it("is filled again when its folder is missing, and the canonical copy keeps every file", async () => {
    const first = await agreeOn(30);
    await rm(host.root, { recursive: true, force: true });
    const done = await round(first.base);
    expect(done.deleted).toBe(0);
    expect(await serverFiles()).toBe(31);
    expect(await text(host.root, "frames/f-29.txt")).toBe("f29");
  });

  it("is filled again when its folder is replaced by an empty one between rounds", async () => {
    const first = await agreeOn(30);
    await rm(host.root, { recursive: true, force: true });
    await mkdir(host.root);
    host = sharedTree(host.root);
    const done = await round(first.base);
    expect(done.deleted).toBe(0);
    expect(await serverFiles()).toBe(31);
    expect(await text(host.root, "notes.md")).toBe("keep me");
  });

  it("is filled again when it kept its name but lost a folder's worth of files", async () => {
    const first = await agreeOn(30);
    await rm(join(host.root, "frames"), { recursive: true });
    const done = await round(first.base);
    expect(done.deleted).toBe(0);
    expect(done.refused).toMatchObject([{ on: "server" }]);
    expect(done.refused[0]!.paths).toHaveLength(30);
    expect(await serverFiles()).toBe(31);
    expect(await text(host.root, "frames/f-0.txt")).toBe("f0");
    const again = await round(done.base);
    expect(again.refused).toEqual([]);
    expect(again.copied + again.deleted + again.deferred).toBe(0);
  });

  it("still carries a genuine delete of one file, and keeps it in the trash there", async () => {
    const first = await agreeOn(30);
    await rm(join(host.root, "frames/f-3.txt"));
    const done = await round(first.base);
    expect(done).toMatchObject({ deleted: 1, refused: [] });
    expect(await exists(server.root, "frames/f-3.txt")).toBe(false);
    expect(await trashed(server.root)).toEqual(["frames/f-3.txt"]);
    expect(await serverFiles()).toBe(30);
  });

  it("still carries a genuine delete of a small folder", async () => {
    await put(server.root, "small/a.txt", "a");
    await put(server.root, "small/b.txt", "b");
    await put(server.root, "small/c.txt", "c");
    const first = await agreeOn(30);
    await rm(join(host.root, "small"), { recursive: true });
    const done = await round(first.base);
    expect(done).toMatchObject({ deleted: 3, refused: [] });
    expect(await exists(server.root, "small")).toBe(false);
    expect(await trashed(server.root)).toEqual(["small/a.txt", "small/b.txt", "small/c.txt"]);
  });

  it("never empties a mirror with unsent work when the canonical copy is wiped", async () => {
    const first = await agreeOn(30);
    await put(host.root, "draft.md", "not sent yet");
    await rm(server.root, { recursive: true, force: true });
    server = sharedTree(server.root);
    const done = await round(first.base);
    expect(done.deleted).toBe(0);
    expect((await run(host.list)).entries).toHaveLength(32);
    expect(await serverFiles()).toBe(32);
    expect(await text(server.root, "draft.md")).toBe("not sent yet");
  });
});

describe("a round cut by its budget", () => {
  it("agrees only on what is on both sides, so the next round deletes nothing and finishes", async () => {
    for (let n = 0; n < 30; n += 1) await put(server.root, `notes/n-${n}.md`, `n${n}`);
    const first = await cutAt(10)(NO_BASE);
    expect(first).toMatchObject({ copied: 10, left: 20, cut: true });
    const onHost = new Map((await run(host.list)).entries.map((e) => [e.path, e.sha256]));
    for (const [path, sha256] of Object.entries(first.base.files))
      expect(onHost.get(path), path).toBe(sha256);
    const rest = await roundsOf(10, first.base);
    expect(rest.reduce((sum, r) => sum + r.deleted, 0)).toBe(0);
    expect(rest.reduce((sum, r) => sum + r.copied, 0)).toBe(20);
    expect(await serverFiles()).toBe(30);
    expect((await run(host.list)).entries).toHaveLength(30);
    expect(Object.keys(rest.at(-1)!.base.files)).toHaveLength(30);
  });

  it("keeps what was agreed for a change it never reached", async () => {
    const agreedOn = await agreeOn(5);
    for (let n = 0; n < 5; n += 1) await put(server.root, `frames/f-${n}.txt`, `changed ${n}`);
    const done = await cutAt(2)(agreedOn.base);
    expect(done).toMatchObject({ copied: 2, left: 3 });
    // notes.md, unchanged, and the three changes the round never reached keep their entries.
    const kept = Object.entries(agreedOn.base.files).filter(
      ([path, sha256]) => done.base.files[path] === sha256,
    );
    expect(kept).toHaveLength(4);
    const again = await roundsOf(2, done.base);
    expect(again.reduce((sum, r) => sum + r.copied, 0)).toBe(3);
    expect(await text(host.root, "frames/f-4.txt")).toBe("changed 4");
  });

  it("still refuses, in every round, a delete the cap refuses whole", async () => {
    const first = await agreeOn(30);
    await rm(join(host.root, "frames"), { recursive: true });
    // Five steps a round: a slice of five deletes would pass the cap; the whole thirty don't.
    const rounds = await roundsOf(5, first.base);
    expect(rounds.length).toBeGreaterThan(1);
    expect(rounds[0]!.refused).toMatchObject([{ on: "server" }]);
    expect(rounds[0]!.refused[0]!.paths).toHaveLength(30);
    expect(rounds.reduce((sum, r) => sum + r.deleted, 0)).toBe(0);
    expect(await serverFiles()).toBe(31);
    expect(await text(host.root, "frames/f-29.txt")).toBe("f29");
  });

  it("tries a step even when listing took all of its time, so slow listings still make progress", async () => {
    await put(server.root, "a.md", "a");
    await put(server.root, "b.md", "b");
    const done = await run(
      syncRound(side(server), side(host), NO_BASE, { steps: 200, within: "0 millis" }),
    );
    expect(done).toMatchObject({ copied: 1, left: 1, cut: true });
  });

  it("starts no step past its deadline, and counts the machine's files it didn't send", async () => {
    await put(host.root, "a.md", "a");
    await put(server.root, "b.md", "b");
    const done = await run(
      syncRound(
        side(server),
        side(host),
        NO_BASE,
        { steps: 200, within: "1 minute", until: 0 },
        { upOnly: true },
      ),
    );
    expect(done).toMatchObject({ copied: 0, left: 2, unsent: 1 });
    expect(await exists(server.root, "a.md")).toBe(false);
  });

  it("can't say how much the machine left unsent when its listing was cut off", async () => {
    await put(host.root, "a.md", "a");
    const cutOff: SharedSide = {
      ...side(host),
      list: Effect.map(host.list, (listing) => ({ ...listing, complete: false })),
    };
    const done = await run(
      syncRound(side(server), cutOff, NO_BASE, SHARED_ROUND_BUDGET, { upOnly: true }),
    );
    expect(done.copied).toBe(1);
    expect(done.unsent).toBeUndefined();
  });

  it("goes deletes first, then the machine's files up, then what the machine is owed", async () => {
    const first = await agreeOn(0);
    await put(server.root, "down.md", "to the machine");
    await put(host.root, "up.md", "from the machine");
    await rm(join(host.root, "notes.md"));
    const done = await cutAt(2)(first.base);
    expect(done).toMatchObject({ deleted: 1, copied: 1, copiedUp: 1, left: 1, cut: true });
    expect(await exists(server.root, "notes.md")).toBe(false);
    expect(await text(server.root, "up.md")).toBe("from the machine");
    expect(await exists(host.root, "down.md")).toBe(false);
  });
});

const listingOf = (entries: ReadonlyArray<{ path: string; sha256: string }>) => ({
  entries: entries.map((entry) => ({ ...entry, size: 1, mtimeMs: 1 })),
  held: [],
  complete: true,
});

describe("a file an agent's tool deleted", () => {
  const listed = listingOf;
  const none = listed([]);
  const removedB = new Map([["plan.md", { removed: "B", earlier: ["A"] }]]);

  it("is deleted from a machine only at the version the tool removed, whatever the two agreed", () => {
    const holdsB = listed([{ path: "plan.md", sha256: "B" }]);
    const holdsA = listed([{ path: "plan.md", sha256: "A" }]);
    const deleteB = [{ kind: "delete", on: "host", path: "plan.md", ifMatch: "B" }];
    const copyUp = [{ kind: "copy", from: "host", entry: { sha256: "A" }, ifMatch: SHARED_ABSENT }];
    // The removed version, agreed or never agreed: deleted.
    expect(planRound(none, holdsB, { files: { "plan.md": "B" } }, removedB).steps).toEqual(deleteB);
    expect(planRound(none, holdsB, { files: {} }, removedB).steps).toEqual(deleteB);
    // An earlier version the store holds, still as the two agreed it: the machine missed the
    // last change and made none, so its old copy goes too and the delete isn't undone.
    expect(planRound(none, holdsA, { files: { "plan.md": "A" } }, removedB).steps).toEqual([
      { kind: "delete", on: "host", path: "plan.md", ifMatch: "A" },
    ]);
    // Anything else is an edit and goes up: a version the machine went back to, one on a machine
    // with no record, and an agreed one the store no longer holds.
    for (const files of [{ "plan.md": "B" }, {}])
      expect(planRound(none, holdsA, { files }, removedB).steps).toMatchObject(copyUp);
    const dropped = new Map([["plan.md", { removed: "B", earlier: [] }]]);
    expect(planRound(none, holdsA, { files: { "plan.md": "A" } }, dropped).steps).toMatchObject(
      copyUp,
    );
  });

  it("is deleted however many there are, where a lost copy's deletes would be refused", () => {
    const frames = Array.from({ length: SHARED_DELETE_FREE + 5 }, (_, i) => ({
      path: `frames/${i}.png`,
      sha256: `hash-${i}`,
    }));
    const files = Object.fromEntries(frames.map((each) => [each.path, each.sha256]));
    const removed = new Map(
      frames.map((each) => [each.path, { removed: each.sha256, earlier: [] }]),
    );
    const plan = planRound(none, listed(frames), { files }, removed);
    expect(plan.refused).toEqual([]);
    expect(plan.steps.filter((step) => step.kind === "delete")).toHaveLength(frames.length);
    expect(planRound(none, listed(frames), { files }).refused).toHaveLength(1);
  });

  it("is left alone, and counted as still owed, by a round that can't read what the tools deleted", async () => {
    await put(host.root, "agreed.md", "agreed, then deleted by a tool");
    await put(host.root, "new.md", "written on the machine");
    await put(host.root, "both.md", "edited on the machine", 2_000_000_000);
    await put(server.root, "both.md", "on both");
    const there = await run(host.list);
    const both = there.entries.find((entry) => entry.path === "agreed.md")!;
    const base = {
      files: { "agreed.md": both.sha256 },
      server: (await run(server.list)).mirror,
      host: there.mirror,
    };
    const done = await run(
      syncRound(side(server), side(host), base, undefined, {
        intended: Effect.succeed(undefined),
      }),
    );
    // Neither deleted from the machine nor copied up, and both said to be unsent.
    expect(await text(host.root, "agreed.md")).toBe("agreed, then deleted by a tool");
    expect(await text(host.root, "new.md")).toBe("written on the machine");
    expect((await run(server.list)).entries.map((entry) => entry.path)).toEqual(["both.md"]);
    expect(done).toMatchObject({ deleted: 0, deferred: 2, unsent: 2 });
    expect(done.unsentPaths.toSorted()).toEqual(["agreed.md", "new.md"]);
    expect(done.base.files["agreed.md"]).toBe(both.sha256);
    // A file both hold still goes up.
    expect(await text(server.root, "both.md")).toBe("edited on the machine");
  });
});

describe("how many deletes a round makes at once", () => {
  it("makes a few, and a small share of a large folder, at once", () => {
    const all = agreed([...many("a", 200), ...many("b", 100)]);
    expect(tooMany(many("a", SHARED_DELETE_FREE), all)).toBeUndefined();
    expect(tooMany([...many("a", 15), ...many("b", 15)], all)).toBeUndefined();
  });

  it("refuses more than a small share, or every file of a large top-level folder", () => {
    const all = agreed([...many("a", 200), ...many("b", SHARED_DELETE_FREE + 1)]);
    expect(tooMany(many("a", 30), all)).toMatch(/30 of the 221/);
    expect(tooMany(many("b", SHARED_DELETE_FREE + 1), all)).toMatch(/in b\//);
  });
});

describe("a shared folder's trash", () => {
  it("keeps a deleted file for a week, then lets it go", async () => {
    let clock = 1_000_000;
    const tree = sharedTree(join(dir, "kept"), undefined, { now: () => clock });
    await put(tree.root, "a.txt", "a");
    const [entry] = (await run(tree.list)).entries;
    expect(await run(tree.remove("a.txt", entry!.sha256))).toMatchObject({ removed: true });
    clock += SHARED_TRASH_KEEP_MS - 1;
    await run(tree.list);
    expect(await trashed(tree.root)).toEqual(["a.txt"]);
    clock += 2 * 60 * 60 * 1000;
    await run(tree.list);
    expect(await trashed(tree.root)).toEqual([]);
  });

  it("gives way to a file coming in when the folder is full", async () => {
    const tree = sharedTree(join(dir, "tight"), 10);
    await put(tree.root, "old.txt", "oooooooo");
    const [entry] = (await run(tree.list)).entries;
    await run(tree.remove("old.txt", entry!.sha256));
    await put(host.root, "new.txt", "nnnnnnnn");
    const done = await run(syncRound(side(tree), side(host), NO_BASE));
    expect(done.copied).toBe(1);
    expect(await text(tree.root, "new.txt")).toBe("nnnnnnnn");
    expect(await trashed(tree.root)).toEqual([]);
  });
});
