import { SHARED_ABSENT, type SharedListing } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type SharedStandIn, standInName, standInText } from "./stand-in.ts";
import { type SharedStandInTree, withStandIns } from "./stand-in-tree.ts";
import { NO_BASE, planRound, type SharedBase, syncRound } from "./sync.ts";
import { sharedTree, type SharedTree } from "./tree.ts";

// A machine's copy that holds stand-ins: what it lists, what it lets a sync do to one, and that a
// stand-in never travels as the file it stands for.

let dir: string;
let server: SharedTree;
let host: SharedStandInTree;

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
const standInOf = (path: string, body: string, mtimeMs = 1_790_000_000_000): SharedStandIn => ({
  path,
  sha256: sha(body),
  size: Buffer.byteLength(body),
  mtimeMs,
});
const putStandIn = (root: string, standIn: SharedStandIn) =>
  put(root, standInName(standIn.path), standInText(standIn));
const listed = (listing: SharedListing, path: string) =>
  listing.entries.find((entry) => entry.path === path);
const whole = (path: string, body: string, ifMatch: string) => ({
  path,
  offset: 0,
  data: Buffer.from(body).toString("base64"),
  size: Buffer.byteLength(body),
  mtimeMs: 1_790_000_000_000,
  sha256: sha(body),
  ifMatch,
});

const failed = async (effect: Effect.Effect<unknown, unknown>) =>
  (await run(Effect.exit(effect)))._tag === "Failure";
const round = (base: SharedBase) => run(syncRound(server, host, base));
const entryOf = (path: string, body: string, mtimeMs = 1, remote = false) => ({
  path,
  size: Buffer.byteLength(body),
  mtimeMs,
  sha256: sha(body),
  ...(remote ? { remote: true as const } : {}),
});
const listingOf = (entries: ReadonlyArray<ReturnType<typeof entryOf>>): SharedListing => ({
  entries,
  held: [],
  complete: true,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-stand-ins-"));
  server = sharedTree(join(dir, "server"));
  host = withStandIns(sharedTree(join(dir, "host")));
  await run(server.open);
  await run(host.open);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("a copy with stand-ins", () => {
  it("lists a stand-in as its path at the version it names, and never the stand-in's own name", async () => {
    const frame = standInOf("frames/1.png", "pixels");
    await putStandIn(host.root, frame);
    const listing = await run(host.list);
    expect(listed(listing, "frames/1.png")).toEqual({
      path: "frames/1.png",
      size: frame.size,
      mtimeMs: frame.mtimeMs,
      sha256: frame.sha256,
      remote: true,
    });
    expect(listing.entries.map((entry) => entry.path)).toEqual(["frames/1.png"]);
    expect(listing.held).toEqual([]);
  });

  it("holds the path of a stand-in that was edited or renamed, and puts a renamed one back where it stands", async () => {
    const edited = standInOf("edited.png", "a");
    await put(host.root, standInName("edited.png"), `${standInText(edited)}my note\n`);
    await put(host.root, standInName("renamed.png"), standInText(standInOf("other.png", "b")));
    const listing = await run(host.list);
    expect(listing.entries).toEqual([
      expect.objectContaining({ path: "other.png", sha256: sha("b"), remote: true }),
    ]);
    expect(listing.held.toSorted()).toEqual([
      standInName("edited.png"),
      standInName("renamed.png"),
    ]);
  });

  it("lists a real file over a stand-in beside it, and drops the stand-in", async () => {
    await putStandIn(host.root, standInOf("a.md", "old"));
    await put(host.root, "a.md", "written here");
    const listing = await run(host.list);
    expect(listed(listing, "a.md")).toMatchObject({ sha256: sha("written here") });
    expect(listed(listing, "a.md")?.remote).toBeUndefined();
    expect(await exists(host.root, standInName("a.md"))).toBe(false);
  });

  it("never reads, writes or deletes a stand-in's name as a file", async () => {
    const frame = standInOf("f.png", "pixels");
    await putStandIn(host.root, frame);
    const name = standInName("f.png");
    expect(await failed(host.read(name, 0, 100))).toBe(true);
    expect(await failed(host.write(whole(name, "evil", SHARED_ABSENT)))).toBe(true);
    expect(await failed(host.remove(name, sha(standInText(frame))))).toBe(true);
    expect(await text(host.root, name)).toBe(standInText(frame));
  });

  it("takes the body in place of the stand-in for exactly the version it names", async () => {
    const frame = standInOf("frames/1.png", "pixels");
    await putStandIn(host.root, frame);
    expect(await run(host.write(whole("frames/1.png", "other", sha("nope"))))).toMatchObject({
      placed: false,
    });
    expect(await exists(host.root, "frames/1.png")).toBe(false);
    expect(await run(host.write(whole("frames/1.png", "pixels", frame.sha256)))).toMatchObject({
      placed: true,
    });
    expect(await text(host.root, "frames/1.png")).toBe("pixels");
    expect(await exists(host.root, standInName("frames/1.png"))).toBe(false);
  });

  it("deletes a stand-in only for the version it names", async () => {
    const frame = standInOf("f.png", "pixels");
    await putStandIn(host.root, frame);
    expect(await run(host.remove("f.png", sha("newer")))).toMatchObject({ removed: false });
    expect(await exists(host.root, standInName("f.png"))).toBe(true);
    expect(await run(host.remove("f.png", frame.sha256))).toMatchObject({ removed: true });
    expect(await exists(host.root, standInName("f.png"))).toBe(false);
  });

  it("places a stand-in only where there is no file, in place of the one it was asked to replace", async () => {
    const one = standInOf("d/f.png", "one");
    const two = standInOf("d/f.png", "two");
    expect(await run(host.placeStandIn(one, SHARED_ABSENT))).toEqual({ placed: true });
    expect(await run(host.placeStandIn(two, SHARED_ABSENT))).toEqual({ placed: false });
    expect(await run(host.placeStandIn(two, sha("three")))).toEqual({ placed: false });
    expect(await run(host.placeStandIn(two, one.sha256))).toEqual({ placed: true });
    expect(listed(await run(host.list), "d/f.png")?.sha256).toBe(two.sha256);
    await put(host.root, "d/g.png", "real");
    expect(await run(host.placeStandIn(standInOf("d/g.png", "x"), SHARED_ABSENT))).toEqual({
      placed: false,
    });
    expect(await text(host.root, "d/g.png")).toBe("real");
    expect(await readdir(join(host.root, ".gram-trash"))).toEqual([]);
  });

  it("puts back a stand-in a stop left held mid-replace, so its path is never left with nothing", async () => {
    const frame = standInOf("f.png", "pixels");
    const bin = join(host.root, ".gram-trash", "1790000000000-abcd.held");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, standInName("f.png")), standInText(frame));
    const fresh = withStandIns(sharedTree(host.root));
    expect(listed(await run(fresh.list), "f.png")).toMatchObject({
      sha256: frame.sha256,
      remote: true,
    });
  });

  it("never lists a path as gone while the body takes the stand-in's place", async () => {
    for (let n = 0; n < 10; n += 1) {
      const path = `f-${n}.png`;
      const frame = standInOf(path, `pixels ${n}`);
      await putStandIn(host.root, frame);
      const listings = await run(
        Effect.all(
          [
            ...Array.from({ length: 4 }, () => host.list),
            host.write(whole(path, `pixels ${n}`, frame.sha256)).pipe(Effect.as(undefined)),
            ...Array.from({ length: 4 }, () => host.list),
          ],
          { concurrency: "unbounded" },
        ),
      );
      for (const listing of listings)
        if (listing !== undefined) expect(listed(listing, path)?.sha256).toBe(frame.sha256);
    }
  });
});

describe("a round with a copy that has stand-ins", () => {
  it("brings the body down over a stand-in, never sends one up, and drops none on a first copy", async () => {
    await put(server.root, "a.png", "pixels");
    await putStandIn(host.root, standInOf("a.png", "pixels"));
    await putStandIn(host.root, standInOf("gone.png", "was here"));
    const done = await round(NO_BASE);
    expect(await text(host.root, "a.png")).toBe("pixels");
    expect(await exists(host.root, standInName("a.png"))).toBe(false);
    expect(await exists(host.root, standInName("gone.png"))).toBe(true);
    expect(await exists(server.root, "gone.png")).toBe(false);
    expect(await readdir(server.root)).not.toContain(standInName("a.png"));
    expect(done.base.files).toEqual({ "a.png": sha("pixels") });
  });

  it("takes a stand-in an agent deleted as a delete of that version, and of no other", async () => {
    await put(server.root, "a.png", "one");
    await put(server.root, "b.png", "one");
    const agreed = (await round(NO_BASE)).base;
    for (const path of ["a.png", "b.png"]) {
      await rm(join(host.root, path));
      await putStandIn(host.root, standInOf(path, "one"));
    }
    expect(listed(await run(host.list), "a.png")?.remote).toBe(true);
    await rm(join(host.root, standInName("a.png")));
    await rm(join(host.root, standInName("b.png")));
    await put(server.root, "b.png", "two");
    const held = await round({ ...agreed, remote: ["a.png", "b.png"] });
    expect(held.deleted).toBe(0);
    expect(await exists(server.root, "a.png")).toBe(true);
    await round(held.base);
    expect(await exists(server.root, "a.png")).toBe(false);
    expect(await text(server.root, "b.png")).toBe("two");
    expect(await text(host.root, "b.png")).toBe("two");
  });

  it("leaves a file alone on both sides while its stand-in is broken, and deletes it once that is", async () => {
    await put(server.root, "a.png", "one");
    const agreed = (await round(NO_BASE)).base;
    await rm(join(host.root, "a.png"));
    await put(host.root, standInName("a.png"), `${standInText(standInOf("a.png", "one"))}note\n`);
    const left = await round(agreed);
    expect(await text(server.root, "a.png")).toBe("one");
    expect(left.copied + left.deleted).toBe(0);
    await rm(join(host.root, standInName("a.png")));
    await round(left.base);
    expect(await exists(server.root, "a.png")).toBe(false);
  });

  it("leaves alone a path whose stand-in a host without stand-ins lists as a plain file", async () => {
    const plain = sharedTree(join(dir, "old-host"));
    await put(server.root, "a.png", "pixels");
    const first = await run(syncRound(server, plain, NO_BASE));
    await rm(join(plain.root, "a.png"));
    await putStandIn(plain.root, standInOf("a.png", "pixels"));
    const done = await run(syncRound(server, plain, first.base));
    expect(await text(server.root, "a.png")).toBe("pixels");
    expect(await readdir(server.root)).not.toContain(standInName("a.png"));
    expect(done.copied + done.deleted).toBe(0);
  });
});

describe("planning a round against stand-ins", () => {
  it("never copies a stand-in up, however the two sides moved", () => {
    const plan = planRound(
      listingOf([entryOf("a", "server", 1), entryOf("b", "agreed", 1)]),
      listingOf([
        entryOf("a", "mine", 9, true),
        entryOf("b", "edited", 9, true),
        entryOf("c", "x", 9, true),
      ]),
      { files: { a: sha("agreed"), b: sha("agreed"), c: sha("x") } },
    );
    expect(plan.steps.filter((step) => step.kind === "copy" && step.from === "host")).toEqual([]);
    expect(plan.steps).toContainEqual({
      kind: "delete",
      on: "host",
      path: "c",
      ifMatch: sha("x"),
      standIn: true,
    });
  });

  it("counts dropped stand-ins with the machine's other deletes, and keeps them all when that is too many", () => {
    const frames = Array.from({ length: 150 }, (_, n) => `frames/${n}.png`);
    const kept = Array.from({ length: 150 }, (_, n) => `frames/${n}.png`).map((p) => `${p}.txt`);
    const agreed = Object.fromEntries(
      [...frames, ...kept, "notes.md"].map((path) => [path, sha(path)]),
    );
    const plan = planRound(
      listingOf([entryOf("notes.md", "notes.md")]),
      listingOf([
        entryOf("notes.md", "notes.md"),
        ...frames.map((path) => entryOf(path, path, 1, true)),
        ...kept.map((path) => entryOf(path, path)),
      ]),
      { files: agreed },
    );
    expect(plan.refused.map((refusal) => [refusal.on, refusal.paths.length])).toEqual([
      ["host", 300],
    ]);
    expect(plan.steps.filter((step) => step.kind === "delete")).toEqual([]);
    expect(plan.steps.filter((step) => step.kind === "copy")).toHaveLength(150);
    for (const path of frames) expect(plan.settled[path]).toBe(sha(path));
  });

  it("drops any number of stand-ins for what a tool deleted, and none when the tools' deletes can't be read", () => {
    const frames = Array.from({ length: 200 }, (_, n) => `frames/${n}.png`);
    const onServer = listingOf([entryOf("notes.md", "n")]);
    const onHost = listingOf([
      entryOf("notes.md", "n"),
      ...frames.map((path) => entryOf(path, path, 1, true)),
    ]);
    const base = { files: Object.fromEntries(frames.map((path) => [path, sha(path)])) };
    const removed = new Map(frames.map((path) => [path, { removed: sha(path), earlier: [] }]));
    const plan = planRound(onServer, onHost, base, removed);
    expect(plan.refused).toEqual([]);
    expect(plan.steps.filter((step) => step.kind === "delete")).toHaveLength(200);
    const blind = planRound(onServer, onHost, base, "unknown");
    expect(blind.steps).toEqual([]);
    expect(blind.settled[frames[0]!]).toBe(sha(frames[0]!));
  });

  it("carries no stand-in's name either way", () => {
    const name = standInName("a.png");
    const plan = planRound(
      listingOf([entryOf(name, "s")]),
      listingOf([entryOf(`${name}x`, "h")]),
      NO_BASE,
    );
    expect(
      plan.steps.map((step) => (step.kind === "delete" ? step.path : step.entry.path)),
    ).toEqual([`${name}x`]);
  });
});

const caseBlind = (() => {
  const probe = mkdtempSync(join(tmpdir(), "gram-case-"));
  try {
    writeFileSync(join(probe, "Probe"), "");
    return existsSync(join(probe, "probe"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

describe("what the review of the stand-ins found", () => {
  it.skipIf(!caseBlind)(
    "keeps the stand-in when the file beside it is another spelling of its name",
    async () => {
      const frame = standInOf("foo", "the real foo");
      await putStandIn(host.root, frame);
      await put(host.root, "FOO", "another file");
      const listing = await run(host.list);
      expect(listed(listing, "foo")).toMatchObject({ sha256: frame.sha256, remote: true });
      expect(listed(listing, "FOO")).toMatchObject({ sha256: sha("another file") });
      expect(await exists(host.root, standInName("foo"))).toBe(true);
    },
  );

  it("drops no stand-in on a first copy, and one a tool deleted even then", () => {
    const plan = planRound(
      listingOf([]),
      listingOf([entryOf("kept", "k", 1, true), entryOf("gone", "g", 1, true)]),
      NO_BASE,
      new Map([["gone", { removed: sha("g"), earlier: [] }]]),
    );
    expect(plan.steps).toEqual([
      { kind: "delete", on: "host", path: "gone", ifMatch: sha("g"), standIn: true },
    ]);
  });

  it("holds a person's own .gram-remote file beside a real file, and keeps the real file in step", async () => {
    await put(host.root, "notes", "mine");
    await put(host.root, standInName("notes"), "my notes about notes");
    const listing = await run(host.list);
    expect(listed(listing, "notes")).toMatchObject({ sha256: sha("mine") });
    expect(listing.held).toEqual([standInName("notes")]);
    await run(syncRound(server, host, NO_BASE));
    expect(await text(server.root, "notes")).toBe("mine");
    expect(await exists(server.root, standInName("notes"))).toBe(false);
  });

  it("drops after a body only the stand-in for the version the body replaced", async () => {
    const one = standInOf("a.png", "one");
    const two = standInOf("a.png", "two");
    await putStandIn(host.root, one);
    const racing = withStandIns({
      ...host,
      write: (request, careful) =>
        Effect.promise(() => putStandIn(host.root, two)).pipe(
          Effect.andThen(host.write(request, careful)),
        ),
    });
    expect(await run(racing.write(whole("a.png", "one", one.sha256)))).toMatchObject({
      placed: true,
    });
    expect(await text(host.root, standInName("a.png"))).toBe(standInText(two));
  });

  it("waits for a stop's held stand-in to be put back before placing one over it", async () => {
    const old = standInOf("f.png", "one");
    const bin = join(host.root, ".gram-trash", "1790000000000-abcd.held");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, standInName("f.png")), standInText(old));
    const fresh = withStandIns(sharedTree(host.root));
    expect(await run(fresh.placeStandIn(standInOf("f.png", "two"), old.sha256))).toEqual({
      placed: true,
    });
    expect(listed(await run(fresh.list), "f.png")?.sha256).toBe(sha("two"));
  });
});
