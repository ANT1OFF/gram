/* oxlint-disable anti-slop/no-module-mocking -- runs a racing writer, or copies the folder as a stop would leave it, between two of the tree's file moves */
import { SHARED_ABSENT, SHARED_PART_BYTES } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import {
  cp,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharedTree, type SharedTree } from "./tree.ts";

/** Hooks into the tree's own file calls. */
const moves = vi.hoisted(() => ({
  /** Run before or after one of its renames or links, with the two paths. */
  on: undefined as
    | undefined
    | ((
        when: "before" | "after",
        op: "rename" | "link",
        from: string,
        to: string,
      ) => Promise<void>),
  /** Run once a folder at `path` has been read. */
  read: undefined as undefined | ((path: string) => void),
  /** How many handles are open for writing on files coming in: now, and the most at once. */
  writers: { now: 0, most: 0 },
  /** The error a link from `from` to `to` fails with, in place of being made. */
  refuse: undefined as undefined | ((from: string, to: string) => string | undefined),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>();
  const watched =
    (op: "rename" | "link") =>
    async (from: string, to: string): Promise<void> => {
      await moves.on?.("before", op, from, to);
      const code = op === "link" ? moves.refuse?.(from, to) : undefined;
      if (code !== undefined) throw Object.assign(new Error(`synthetic ${code}`), { code });
      await real[op](from, to);
      await moves.on?.("after", op, from, to);
    };
  const watchedReaddir = (async (...args: Parameters<typeof real.readdir>) => {
    const names = await real.readdir(...args);
    moves.read?.(String(args[0]));
    return names;
  }) as typeof real.readdir;
  const countedOpen = (async (...args: Parameters<typeof real.open>) => {
    const handle = await real.open(...args);
    const flags = args[1];
    const writes = typeof flags === "number" && (flags & 3) !== 0;
    if (!writes || !String(args[0]).includes(".gram-incoming")) return handle;
    moves.writers.now += 1;
    moves.writers.most = Math.max(moves.writers.most, moves.writers.now);
    const close = handle.close.bind(handle);
    handle.close = async () => {
      moves.writers.now -= 1;
      await close();
    };
    return handle;
  }) as typeof real.open;
  return {
    ...real,
    rename: watched("rename"),
    link: watched("link"),
    readdir: watchedReaddir,
    open: countedOpen,
  };
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gram-tree-steps-"));
});
afterEach(() => {
  moves.on = undefined;
  moves.read = undefined;
  moves.refuse = undefined;
  moves.writers = { now: 0, most: 0 };
  rmSync(dir, { recursive: true, force: true });
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const run = <A>(effect: Effect.Effect<A, unknown>) => Effect.runPromise(effect);
const put = async (root: string, path: string, text: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
};
const text = (path: string) => readFile(path, "utf8").catch(() => undefined);
const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** The files under `root`'s trash, with what each holds, and whether a bin is still held. */
const trashOf = async (root: string) => {
  const texts: string[] = [];
  const bins = await readdir(join(root, ".gram-trash")).catch(() => []);
  const walk = async (folder: string) => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      const at = join(folder, entry.name);
      if (entry.isDirectory()) await walk(at);
      else if (entry.isFile()) texts.push(await readFile(at, "utf8"));
    }
  };
  await walk(join(root, ".gram-trash"));
  return { texts: texts.toSorted(), held: bins.filter((bin) => bin.endsWith(".held")).length };
};

const writing = (path: string, body: string, ifMatch: string) => ({
  path,
  offset: 0,
  data: Buffer.from(body).toString("base64"),
  size: Buffer.byteLength(body),
  mtimeMs: 1_800_000_000_000,
  sha256: sha(body),
  ifMatch,
});

/** Whether `to` is `path` in the folder at `root`, as the tree names it for its own moves. */
const isPath = (root: string, path: string, to: string) =>
  to === join(root, path) || (to.startsWith("/proc/self/fd/") && to.endsWith(`/${path}`));
const intoHeld = (to: string) => to.includes(".held/");

const CAREFUL = { careful: true } as const;

describe("a write that replaces a file", () => {
  it("leaves a file another writer put there after it looked, and takes nothing", async () => {
    const root = join(dir, "folder");
    await put(root, "a.txt", "old");
    const tree = sharedTree(root);
    await run(tree.list);
    moves.on = async (when, op, _from, to) => {
      if (when !== "before" || op !== "rename" || !intoHeld(to)) return;
      moves.on = undefined;
      // An editor's save: a new file renamed over the old one.
      await writeFile(join(dir, "racer"), "racer");
      await rename(join(dir, "racer"), join(root, "a.txt"));
    };
    expect(await run(tree.write(writing("a.txt", "new", sha("old"))))).toEqual({ placed: false });
    expect(await text(join(root, "a.txt"))).toBe("racer");
    expect(await trashOf(root)).toEqual({ texts: [], held: 0 });
  });

  it("leaves an edit that kept the file's size and time", async () => {
    const root = join(dir, "folder");
    await put(root, "a.txt", "aaaa");
    await utimes(join(root, "a.txt"), 1_700_000_000, 1_700_000_000);
    const tree = sharedTree(root);
    await run(tree.list);
    moves.on = async (when, op, _from, to) => {
      if (when !== "before" || op !== "rename" || !intoHeld(to)) return;
      moves.on = undefined;
      await writeFile(join(root, "a.txt"), "bbbb");
      await utimes(join(root, "a.txt"), 1_700_000_000, 1_700_000_000);
    };
    expect(await run(tree.write(writing("a.txt", "new!", sha("aaaa"))))).toEqual({
      placed: false,
    });
    expect(await text(join(root, "a.txt"))).toBe("bbbb");
    expect(await trashOf(root)).toEqual({ texts: [], held: 0 });
  });

  it("never lands on a file made while the old one was held, and keeps both", async () => {
    const root = join(dir, "folder");
    await put(root, "a.txt", "old");
    const tree = sharedTree(root);
    await run(tree.list);
    moves.on = async (when, op, _from, to) => {
      if (when !== "after" || op !== "rename" || !intoHeld(to)) return;
      moves.on = undefined;
      await writeFile(join(root, "a.txt"), "made meanwhile", { flag: "wx" });
    };
    const done = await run(tree.write(writing("a.txt", "new", sha("old")), CAREFUL));
    expect(done).toMatchObject({ placed: false, displaced: { sha256: sha("old"), size: 3 } });
    expect(await text(join(root, "a.txt"))).toBe("made meanwhile");
    expect(await text(done.displaced!.at)).toBe("old");
    expect(await trashOf(root)).toEqual({ texts: ["old"], held: 0 });
  });

  it("is refused when the folder has no room for the new file beside the old one it keeps", async () => {
    const root = join(dir, "folder");
    await put(root, "a.txt", "six by");
    const tool = sharedTree(root, 9);
    await run(tool.list);
    const refused = await run(
      Effect.result(tool.write(writing("a.txt", "eight by", sha("six by")), CAREFUL)),
    );
    expect(refused._tag).toBe("Failure");
    expect(await text(join(root, "a.txt"))).toBe("six by");
    // A sync's write keeps no copy in the folder, so the same file fits.
    expect(await run(tool.write(writing("a.txt", "eight by", sha("six by"))))).toEqual({
      placed: true,
    });
    // And once the old one is in the trash, both are counted.
    const kept = sharedTree(root, 20);
    await run(kept.list);
    expect(
      await run(kept.write(writing("a.txt", "another 10", sha("eight by")), CAREFUL)),
    ).toMatchObject({ placed: true, displaced: { sha256: sha("eight by") } });
    const full = await run(
      Effect.result(kept.write(writing("b.txt", "three", SHARED_ABSENT), CAREFUL)),
    );
    expect(full._tag).toBe("Failure");
  });

  it("leaves another name of the same file, outside the folder, as it was", async () => {
    const root = join(dir, "folder");
    await put(root, "a.txt", "old");
    await link(join(root, "a.txt"), join(dir, "other-name"));
    const tree = sharedTree(root);
    await run(tree.list);
    expect(await run(tree.write(writing("a.txt", "new", sha("old"))))).toEqual({ placed: true });
    expect(await text(join(root, "a.txt"))).toBe("new");
    expect(await text(join(dir, "other-name"))).toBe("old");
  });

  it("is seen whole by a listing that walks the folder meanwhile", async () => {
    const root = join(dir, "folder");
    await put(root, "a.txt", "old");
    const other = sharedTree(root);
    await run(other.list);
    let listing: ReturnType<typeof run<Effect.Success<SharedTree["list"]>>> | undefined;
    let claimed: string | undefined;
    const tree = sharedTree(root, undefined, {
      claimReplaced: async (held) => {
        claimed = join(dir, "claimed");
        await rename(held, claimed);
        return claimed;
      },
    });
    moves.on = async (when, op, _from, to) => {
      if (when !== "after" || op !== "rename" || !intoHeld(to)) return;
      moves.on = undefined;
      // The other listing reads the folder while a.txt is held out of it.
      const walked = new Promise<void>((done) => {
        moves.read = (path) => {
          if (path !== root) return;
          moves.read = undefined;
          done();
        };
      });
      listing = run(other.list);
      await walked;
    };
    expect(await run(tree.write(writing("a.txt", "new", sha("old"))))).toEqual({
      placed: true,
      setAside: claimed,
    });
    expect(await text(claimed!)).toBe("old");
    expect((await listing)!.entries).toMatchObject([{ path: "a.txt", sha256: sha("new") }]);
  });
});

describe("a write to a path that holds nothing", () => {
  it("never lands on a file another writer made after it looked", async () => {
    const root = join(dir, "folder");
    mkdirSync(root, { recursive: true });
    const tree = sharedTree(root);
    await run(tree.list);
    moves.on = async (when, op, from, to) => {
      if (when !== "before" || !from.includes(".gram-incoming") || !isPath(root, "a.txt", to))
        return;
      expect(op).toBe("link");
      moves.on = undefined;
      await writeFile(join(root, "a.txt"), "made meanwhile");
    };
    expect(await run(tree.write(writing("a.txt", "new", SHARED_ABSENT), CAREFUL))).toEqual({
      placed: false,
    });
    expect(await text(join(root, "a.txt"))).toBe("made meanwhile");
  });
});

const parts = (path: string, all: Buffer, offset: number, ifMatch: string) => ({
  path,
  offset,
  data: all.subarray(offset, offset + SHARED_PART_BYTES).toString("base64"),
  size: all.length,
  mtimeMs: 1_800_000_000_000,
  sha256: createHash("sha256").update(all).digest("hex"),
  ifMatch,
});
const incoming = async (root: string) => readdir(join(root, ".gram-incoming")).catch(() => []);

describe("the name a file comes in under", () => {
  it("is gone once the file is placed, so no later write reaches the file through it", async () => {
    const root = join(dir, "folder");
    const tree = sharedTree(root);
    await run(tree.list);
    let namesWhenPlaced: string[] | undefined;
    moves.on = async (when, op, from, to) => {
      if (when !== "after" || op !== "link" || !from.includes(".gram-incoming")) return;
      expect(isPath(root, "p.md", to)).toBe(true);
      moves.on = undefined;
      // What a stop here would leave: the file in place, still named in incoming.
      namesWhenPlaced = await incoming(root);
      await cp(root, join(dir, "stopped"), { recursive: true });
    };
    expect(await run(tree.write(writing("p.md", "version X", SHARED_ABSENT)))).toEqual({
      placed: true,
    });
    expect(namesWhenPlaced).toHaveLength(1);
    expect(await incoming(root)).toEqual([]);
    // An agent edits the file in place, and a later write of the same version, decided for
    // another file than is there, changes nothing.
    await writeFile(join(root, "p.md"), "an edit, not yet listed");
    expect(await run(tree.write(writing("p.md", "version X", sha("something else"))))).toEqual({
      placed: false,
    });
    expect(await text(join(root, "p.md"))).toBe("an edit, not yet listed");
    expect(await incoming(root)).toEqual([]);
  });

  it("left as a second name of a file by a stop is unlinked when the folder is next opened, the file untouched", async () => {
    const root = join(dir, "folder");
    await put(root, "p.md", "version X");
    await mkdir(join(root, ".gram-incoming"));
    const leftover = join(root, ".gram-incoming", "left-by-a-stop");
    await link(join(root, "p.md"), leftover);
    await writeFile(join(root, "p.md"), "an edit, not yet listed");
    const tree = sharedTree(root);
    expect(await run(tree.write(writing("p.md", "version X", sha("something else"))))).toEqual({
      placed: false,
    });
    expect(await text(join(root, "p.md"))).toBe("an edit, not yet listed");
    expect(await incoming(root)).toEqual([]);
    expect((await stat(join(root, "p.md"))).nlink).toBe(1);
  });

  it("is each upload's own: a second upload of the same file, begun while the first is placed, harms neither", async () => {
    const root = join(dir, "folder");
    const tree = sharedTree(root);
    await run(tree.list);
    const all = Buffer.alloc(SHARED_PART_BYTES + 1000, 7);
    let second: unknown;
    moves.on = async (when, op, from) => {
      if (when !== "after" || op !== "link" || !from.includes(".gram-incoming")) return;
      moves.on = undefined;
      second = await run(Effect.result(tree.write(parts("p.bin", all, 0, SHARED_ABSENT))));
    };
    await run(tree.write(parts("p.bin", all, 0, SHARED_ABSENT)));
    const first = await run(tree.write(parts("p.bin", all, SHARED_PART_BYTES, SHARED_ABSENT)));
    expect(first).toEqual({ placed: true });
    expect(second).toMatchObject({ _tag: "Success", success: { placed: false } });
    const live = await readFile(join(root, "p.bin"));
    expect(live.length).toBe(all.length);
    expect(live.equals(all)).toBe(true);
    // The second upload's own last part finds the path taken, by the same bytes.
    expect(await run(tree.write(parts("p.bin", all, SHARED_PART_BYTES, SHARED_ABSENT)))).toEqual({
      placed: false,
    });
    expect((await readFile(join(root, "p.bin"))).equals(all)).toBe(true);
    expect(await incoming(root)).toEqual([]);
  });

  it("is written by one part at a time, so a twin's part can't still write once the file is placed", async () => {
    const root = join(dir, "folder");
    const tree = sharedTree(root);
    await run(tree.list);
    const whole = "AAAABBBB";
    const part = (data: string, offset: number) => ({
      path: "p.md",
      offset,
      data: Buffer.from(data).toString("base64"),
      size: whole.length,
      mtimeMs: 1_800_000_000_000,
      sha256: sha(whole),
      ifMatch: SHARED_ABSENT,
    });
    await run(tree.write(part("AAAA", 0)));
    // The same upload's last part three times at once, one of them with other bytes.
    const ends = await Promise.all(
      ["BBBB", "XXXX", "BBBB"].map((data) => run(Effect.result(tree.write(part(data, 4))))),
    );
    expect(moves.writers.most).toBe(1);
    expect(ends.filter((end) => end._tag === "Success" && end.success.placed).length).toBeLessThan(
      2,
    );
    // Placed whole or not at all: the other bytes never reach the path.
    expect([undefined, whole]).toContain(await text(join(root, "p.md")));
    expect(await incoming(root)).toEqual([]);
  });

  it("refuses a later part once its upload was begun again", async () => {
    const root = join(dir, "folder");
    const tree = sharedTree(root);
    await run(tree.list);
    const all = Buffer.alloc(SHARED_PART_BYTES + 1000, 7);
    await run(tree.write(parts("p.bin", all, 0, SHARED_ABSENT)));
    await run(tree.write(parts("p.bin", all, 0, SHARED_ABSENT)));
    expect(await incoming(root)).toHaveLength(1);
    expect(await run(tree.write(parts("p.bin", all, SHARED_PART_BYTES, SHARED_ABSENT)))).toEqual({
      placed: true,
    });
    const gone = tree.write(parts("p.bin", all, SHARED_PART_BYTES, SHARED_ABSENT));
    expect((await run(Effect.result(gone)))._tag).toBe("Failure");
    expect((await readFile(join(root, "p.bin"))).equals(all)).toBe(true);
  });
});

describe("where a link is refused", () => {
  it("fails the write when the file system has hard links, never renaming over the path instead", async () => {
    const root = join(dir, "folder");
    const tree = sharedTree(root);
    await run(tree.list);
    moves.refuse = (_from, to) => (isPath(root, "a.txt", to) ? "EPERM" : undefined);
    const refused = await run(Effect.result(tree.write(writing("a.txt", "new", SHARED_ABSENT))));
    expect(refused._tag).toBe("Failure");
    expect(await exists(join(root, "a.txt"))).toBe(false);
  });

  it("leaves nothing of its test for hard links in the folder when a stop lands mid-test", async () => {
    const root = join(dir, "folder");
    const stopped = join(dir, "stopped");
    await put(root, "a.txt", "old");
    const tree = sharedTree(root);
    await run(tree.list);
    moves.refuse = (_from, to) => (isPath(root, "a.txt", to) ? "EPERM" : undefined);
    moves.on = async (when, op, from) => {
      if (when !== "after" || op !== "link" || !from.includes(".held/")) return;
      moves.on = undefined;
      // The old file is held, with a second name beside it that tests whether links work.
      await cp(root, stopped, { recursive: true });
    };
    const refused = await run(Effect.result(tree.write(writing("a.txt", "new", sha("old")))));
    expect(refused._tag).toBe("Failure");
    expect(await exists(stopped)).toBe(true);
    moves.refuse = undefined;
    const listing = await run(sharedTree(stopped).list);
    expect(listing.entries).toMatchObject([{ path: "a.txt", sha256: sha("old") }]);
    expect(listing.entries).toHaveLength(1);
    expect(await readdir(stopped)).not.toContainEqual(expect.stringContaining("link-"));
    expect(listing.held).toEqual([]);
    expect(await trashOf(stopped)).toEqual({ texts: [], held: 0 });
  });

  it("looks and then renames only where no hard link can be made at all", async () => {
    const root = join(dir, "folder");
    await put(root, "b.txt", "there");
    const tree = sharedTree(root);
    await run(tree.list);
    moves.refuse = () => "EPERM";
    expect(await run(tree.write(writing("a.txt", "new", SHARED_ABSENT)))).toEqual({
      placed: true,
    });
    expect(await text(join(root, "a.txt"))).toBe("new");
    expect(await run(tree.write(writing("b.txt", "new", SHARED_ABSENT)))).toEqual({
      placed: false,
    });
    expect(await text(join(root, "b.txt"))).toBe("there");
  });
});

describe("a delete", () => {
  it("moves to the trash only the file it was decided for", async () => {
    const root = join(dir, "folder");
    await put(root, "notes/a.txt", "aaaa");
    await utimes(join(root, "notes/a.txt"), 1_700_000_000, 1_700_000_000);
    const tree = sharedTree(root);
    await run(tree.list);
    moves.on = async (when, op, _from, to) => {
      if (when !== "before" || op !== "rename" || !intoHeld(to)) return;
      moves.on = undefined;
      await writeFile(join(root, "notes/a.txt"), "bbbb");
      await utimes(join(root, "notes/a.txt"), 1_700_000_000, 1_700_000_000);
    };
    expect(await run(tree.remove("notes/a.txt", sha("aaaa")))).toEqual({ removed: false });
    expect(await text(join(root, "notes/a.txt"))).toBe("bbbb");
    expect(await trashOf(root)).toEqual({ texts: [], held: 0 });
    const removed = await run(tree.remove("notes/a.txt", sha("bbbb")));
    expect(removed.removed).toBe(true);
    expect(await text(removed.trash!)).toBe("bbbb");
    expect(await exists(join(root, "notes"))).toBe(false);
  });

  it("keeps what it took and a file made meanwhile, and says where the first went", async () => {
    const root = join(dir, "folder");
    await put(root, "a.txt", "old");
    const tree = sharedTree(root);
    await run(tree.list);
    moves.on = async (when, op, _from, to) => {
      if (when !== "before" || op !== "rename" || !intoHeld(to)) return;
      moves.on = async (after, again, _a, held) => {
        if (after !== "after" || again !== "rename" || !intoHeld(held)) return;
        moves.on = undefined;
        await writeFile(join(root, "a.txt"), "made meanwhile", { flag: "wx" });
      };
      await writeFile(join(root, "a.txt"), "edited");
    };
    const done = await run(tree.remove("a.txt", sha("old")));
    expect(done).toMatchObject({ removed: false, displaced: { sha256: sha("edited") } });
    expect(await text(join(root, "a.txt"))).toBe("made meanwhile");
    expect(await text(done.displaced!.at)).toBe("edited");
  });
});

/** Runs `step` on a folder with one file, copying the folder as a stop at the named move leaves it. */
const stopAt = async (
  when: "before" | "after",
  which: (op: "rename" | "link", from: string, to: string) => boolean,
  step: (tree: SharedTree) => Effect.Effect<unknown, unknown>,
) => {
  const root = join(dir, "folder");
  const stopped = join(dir, "stopped");
  await put(root, "notes/a.txt", "old");
  const tree = sharedTree(root);
  await run(tree.list);
  moves.on = async (at, op, from, to) => {
    if (at !== when || !which(op, from, to)) return;
    moves.on = undefined;
    await cp(root, stopped, { recursive: true });
  };
  await run(step(tree));
  expect(await exists(stopped)).toBe(true);
  return { root, stopped };
};

describe("a stop between two moves", () => {
  it("after a write took the old file leaves it held, and the next opening puts it back", async () => {
    const { stopped } = await stopAt(
      "after",
      (op, _from, to) => op === "rename" && intoHeld(to),
      (tree) => tree.write(writing("notes/a.txt", "new", sha("old"))),
    );
    expect(await text(join(stopped, "notes/a.txt"))).toBeUndefined();
    expect(await trashOf(stopped)).toEqual({ texts: ["old"], held: 1 });
    const listing = await run(sharedTree(stopped).list);
    expect(listing.entries).toMatchObject([{ path: "notes/a.txt", sha256: sha("old") }]);
    expect(await trashOf(stopped)).toEqual({ texts: [], held: 0 });
  });

  it("after a write placed the new file leaves both, the old one in the trash", async () => {
    const { stopped } = await stopAt(
      "after",
      (op, from) => op === "link" && from.includes(".gram-incoming"),
      (tree) => tree.write(writing("notes/a.txt", "new", sha("old"))),
    );
    const listing = await run(sharedTree(stopped).list);
    expect(listing.entries).toMatchObject([{ path: "notes/a.txt", sha256: sha("new") }]);
    expect(await trashOf(stopped)).toEqual({ texts: ["old"], held: 0 });
  });

  it("after a delete took the file, before it was checked, puts it back", async () => {
    const { stopped } = await stopAt(
      "after",
      (op, _from, to) => op === "rename" && intoHeld(to),
      (tree) => tree.remove("notes/a.txt", sha("old")),
    );
    const listing = await run(sharedTree(stopped).list);
    expect(listing.entries).toMatchObject([{ path: "notes/a.txt", sha256: sha("old") }]);
    expect(await trashOf(stopped)).toEqual({ texts: [], held: 0 });
  });

  it("leaves a held file where it is when its path has another file again", async () => {
    const { stopped } = await stopAt(
      "after",
      (op, _from, to) => op === "rename" && intoHeld(to),
      (tree) => tree.remove("notes/a.txt", sha("old")),
    );
    await put(stopped, "notes/a.txt", "written after the stop");
    await run(sharedTree(stopped).list);
    expect(await text(join(stopped, "notes/a.txt"))).toBe("written after the stop");
    expect(await trashOf(stopped)).toEqual({ texts: ["old"], held: 0 });
  });

  it("never empties a held bin to make room", async () => {
    const root = join(dir, "folder");
    await put(root, "a.txt", "old old old");
    await put(root, "b.txt", "b");
    const tree = sharedTree(root, 16);
    const other = sharedTree(root, 16);
    await run(tree.list);
    await run(other.list);
    let crowded: string | undefined;
    moves.on = async (when, op, _from, to) => {
      if (when !== "after" || op !== "rename" || !intoHeld(to)) return;
      moves.on = undefined;
      // Another file comes in that fits only if the trash is emptied, while a.txt is held.
      const write = other.write(writing("c.txt", "c".repeat(12), SHARED_ABSENT));
      crowded = (await run(Effect.result(write)))._tag;
    };
    expect(await run(tree.remove("a.txt", sha("old old old")))).toMatchObject({ removed: true });
    expect(crowded).toBe("Failure");
    expect((await trashOf(root)).texts).toEqual(["old old old"]);
  });
});

describe("a path's folders", () => {
  it("are never followed through a link, for a write or a delete", async () => {
    const root = join(dir, "folder");
    const outside = join(dir, "outside");
    await put(outside, "a.txt", "not shared");
    await mkdir(root, { recursive: true });
    await symlink(outside, join(root, "notes"));
    const tree = sharedTree(root);
    await run(tree.list);
    const steps: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
      tree.write(writing("notes/a.txt", "new", sha("not shared")), CAREFUL),
      tree.write(writing("notes/b.txt", "new", SHARED_ABSENT)),
      tree.remove("notes/a.txt", sha("not shared")),
    ];
    for (const step of steps) expect((await run(Effect.result(step)))._tag).toBe("Failure");
    expect(await readdir(outside)).toEqual(["a.txt"]);
    expect(await text(join(outside, "a.txt"))).toBe("not shared");
  });

  it.runIf(process.platform === "linux")(
    "are held by their handle, so one swapped for a link mid-step leads nowhere else",
    async () => {
      const root = join(dir, "folder");
      const outside = join(dir, "outside");
      await put(outside, "a.txt", "not shared");
      await put(root, "notes/a.txt", "old");
      const tree = sharedTree(root);
      await run(tree.list);
      moves.on = async (when, op, _from, to) => {
        if (when !== "before" || op !== "rename" || !intoHeld(to)) return;
        moves.on = undefined;
        await rename(join(root, "notes"), join(dir, "moved"));
        await symlink(outside, join(root, "notes"));
      };
      expect(await run(tree.write(writing("notes/a.txt", "new", sha("old"))))).toEqual({
        placed: false,
      });
      expect(await text(join(outside, "a.txt"))).toBe("not shared");
      expect(await readdir(outside)).toEqual(["a.txt"]);
      expect(await text(join(dir, "moved", "a.txt"))).toBe("old");
    },
  );
});

/** Whether the file system under `dir` matches a name in another case, as macOS's does. */
const matchesAnyCase = (() => {
  const probe = mkdtempSync(join(tmpdir(), "gram-case-"));
  try {
    writeFileSync(join(probe, "name"), "");
    try {
      writeFileSync(join(probe, "NAME"), "", { flag: "wx" });
      return false;
    } catch {
      return true;
    }
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

// Linux's file systems tell "Plan.md" from "plan.md", so these run on macOS only.
describe.runIf(matchesAnyCase)("a name the folder has in another spelling", () => {
  it("is refused as a path to write, never taken as absent", async () => {
    const root = join(dir, "folder");
    await put(root, "notes/plan.md", "the live file");
    const tree = sharedTree(root);
    await run(tree.list);
    for (const path of ["notes/Plan.md", "Notes/plan.md", "Notes/other.md"])
      for (const careful of [CAREFUL, undefined]) {
        const step = tree.write(writing(path, "an old spelling's version", SHARED_ABSENT), careful);
        expect((await run(Effect.result(step)))._tag, path).toBe("Failure");
      }
    expect(await text(join(root, "notes/plan.md"))).toBe("the live file");
    expect(await readdir(join(root, "notes"))).toEqual(["plan.md"]);
    expect(await trashOf(root)).toEqual({ texts: [], held: 0 });
  });

  it("is refused as a path to delete or replace", async () => {
    const root = join(dir, "folder");
    await put(root, "notes/plan.md", "the live file");
    const tree = sharedTree(root);
    await run(tree.list);
    const live = sha("the live file");
    const steps: ReadonlyArray<Effect.Effect<unknown, unknown>> = [
      tree.remove("notes/Plan.md", live),
      tree.remove("Notes/plan.md", live),
      tree.write(writing("notes/Plan.md", "new", live), CAREFUL),
    ];
    for (const step of steps) expect((await run(Effect.result(step)))._tag).toBe("Failure");
    expect(await text(join(root, "notes/plan.md"))).toBe("the live file");
    expect(await trashOf(root)).toEqual({ texts: [], held: 0 });
  });
});
