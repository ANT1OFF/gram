import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SETTINGS as SETTINGS,
  DreamId,
  InvalidState,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendEntry,
  MEMORY_INDEX_TEMPLATE,
  MEMORY_VERSIONS_KEEP,
  memoryRevision,
  memorySnapshotDigest,
  OrchestrationMemory,
  type OrchestrationMemoryShape,
} from "../orchestration/memory.ts";
import { bootContext } from "../orchestration/prompt.ts";
import type {
  CarriedVersion,
  ReplacedText,
  StoredChange,
  StoredFile,
  StoredMemory,
  StoredVersionNote,
} from "../orchestration/memory-stored.ts";
import { carryAll, memoryHere } from "./memory-store.ts";

const TOKEN = "memory-store-token-0123456789abcdef";
const WS = "ws-1";

interface Kept {
  revision: string | undefined;
  version: string;
  readonly versions: Map<string, { note: StoredVersionNote; files: Array<StoredFile> }>;
  readonly history: Array<ReplacedText>;
}

interface Store {
  readonly server: Server;
  readonly url: string;
  readonly kept: Map<string, Kept>;
  readonly calls: Array<string>;
  readonly auths: Set<string | undefined>;
  /** What the server said came of its move, each time it did. */
  readonly moves: Array<unknown>;
  /** Whose memory it held each of those times. */
  readonly keptWhenTold: Array<ReadonlyArray<string>>;
  /** Whether it takes removed workspaces' memory. */
  takesRemoved: boolean;
  /** Answers every call with this instead. */
  status: number | undefined;
  /** Breaks the connection of this many changes, after making them (`made`) or before. */
  cut: { made: boolean; times: number };
  /** Runs before the next change is looked at: someone else changing memory first. */
  before: (() => void) | undefined;
}

const shown = (kept: Kept | undefined): StoredMemory | null =>
  kept?.revision === undefined
    ? null
    : {
        revision: kept.revision,
        version: kept.version,
        files: kept.versions.get(kept.version)!.files,
        versions: [...kept.versions.values()].map(({ note, files }) => ({
          ...note,
          files: files.length,
        })),
      };

const emptyKept = (): Kept => ({
  revision: undefined,
  version: "",
  versions: new Map(),
  history: [],
});

const make = (kept: Kept, change: StoredChange): void => {
  const files = kept.versions.get(kept.version)?.files ?? [];
  const replace = (path: string, content: string | undefined) => {
    const at = files.findIndex((file) => file.path === path);
    if (at >= 0) kept.history.push({ path, at: change.at, content: files[at]!.content });
    if (at >= 0) files.splice(at, 1);
    if (content !== undefined) files.push({ path, content, modifiedAt: change.at });
  };
  if ("set" in change) replace(change.set.path, change.set.content);
  else if ("remove" in change) replace(change.remove, undefined);
  else if ("restore" in change) kept.version = change.restore;
  else {
    const { files: made, drop, ...note } = change.adopt;
    kept.versions.set(note.version, {
      note,
      files: made.map((file) => ({ ...file, modifiedAt: change.at })),
    });
    kept.version = note.version;
    for (const version of drop) kept.versions.delete(version);
  }
  kept.revision = change.revision;
};

/** A deployment's memory store kept in memory, speaking the calls the server makes. */
const memoryStore = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<Store>((resolve) => {
        const server = createServer((req, res) => {
          const chunks: Array<Buffer> = [];
          req.on("data", (chunk: Buffer) => chunks.push(chunk));
          req.on("end", () => {
            const url = new URL(req.url ?? "", "http://store");
            store.calls.push(`${req.method} ${url.pathname}`);
            store.auths.add(req.headers.authorization);
            if (store.status !== undefined) return void res.writeHead(store.status).end();
            const answer = (status: number, body: unknown) =>
              void res.writeHead(status).end(JSON.stringify(body));
            const sent = Buffer.concat(chunks).toString("utf8");
            const [, , , id = "", what, version = ""] = url.pathname.split("/");
            if (id === "") {
              store.moves.push(JSON.parse(sent));
              store.keptWhenTold.push([...store.kept.keys()]);
              return answer(200, { takesRemoved: store.takesRemoved });
            }
            const kept = store.kept.get(id) ?? emptyKept();
            store.kept.set(id, kept);
            if (req.method === "GET" && what === undefined) {
              const known = url.searchParams.get("known");
              return known !== null && known === kept.revision
                ? answer(200, { unchanged: true })
                : answer(200, { memory: shown(kept) });
            }
            if (req.method === "GET") {
              const found = kept.versions.get(version);
              return found === undefined ? answer(404, {}) : answer(200, { files: found.files });
            }
            if (req.method === "PUT") {
              if (kept.revision !== undefined) return answer(409, {});
              const { files, history, ...note } = JSON.parse(sent) as CarriedVersion;
              kept.versions.set(version, { note, files: [...files] });
              kept.history.push(...history);
              return answer(200, {});
            }
            const { before } = store;
            store.before = undefined;
            before?.();
            const change = JSON.parse(sent) as StoredChange;
            const cut = store.cut.times > 0;
            if (cut && !store.cut.made) {
              store.cut.times -= 1;
              return void res.destroy();
            }
            if ((kept.revision ?? null) !== change.expect) return answer(409, {});
            make(kept, change);
            if (cut) {
              store.cut.times -= 1;
              return void res.destroy();
            }
            return answer(200, { memory: shown(kept) });
          });
        });
        const store: Omit<Store, "url"> = {
          server,
          kept: new Map(),
          calls: [],
          auths: new Set(),
          moves: [],
          keptWhenTold: [],
          takesRemoved: true,
          status: undefined,
          cut: { made: true, times: 0 },
          before: undefined,
        };
        server.listen(0, "127.0.0.1", () =>
          resolve(
            Object.assign(store, {
              url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
            }),
          ),
        );
      }),
  ),
  ({ server }) =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
);

const dataDir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "gram-memory-store-"))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

const over = (
  store: Store,
  dir: string,
  on = () => true,
): Effect.Effect<OrchestrationMemoryShape> =>
  memoryHere(
    { dataDir: dir, embed: { repoEvents: "poll", memoryStore: { url: store.url, token: TOKEN } } },
    { getSettings: Effect.sync(() => ({ ...SETTINGS, hosting: { enabled: on() } })) },
  );

const onDisk = (dir: string) =>
  OrchestrationMemory.pipe(Effect.provide(OrchestrationMemory.layerAt(join(dir, "orchestration"))));

const changedElsewhere = (store: Store, path: string, content: string) =>
  make(store.kept.get(WS)!, {
    set: { path, content },
    expect: null,
    revision: `elsewhere-${store.calls.length}`,
    at: 5,
  });

const setUp = Effect.gen(function* () {
  const store = yield* memoryStore;
  const dir = yield* dataDir;
  return { store, dir, memory: yield* over(store, dir) };
});

describe("memory in a deployment's store", () => {
  it.live("keeps notes in the store and nothing on the disk", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      expect(yield* memory.list(WS)).toEqual([]);
      expect(yield* memory.index(WS)).toBe("");
      expect(yield* memory.snapshot(WS)).toEqual({ version: "", files: {} });
      yield* memory.init(WS);
      yield* memory.init(WS);
      expect(yield* memory.index(WS)).toBe(MEMORY_INDEX_TEMPLATE);
      const write = yield* memory.write(WS, "repos/web.md", "one\n");
      expect(write).toMatchObject({ path: "repos/web.md", action: "write", bytes: 4 });
      expect(yield* memory.write(WS, "repos/web.md", "two\n")).toMatchObject({ before: "one\n" });
      expect((yield* memory.list(WS)).map((file) => file.path)).toEqual([
        "MEMORY.md",
        "repos/web.md",
      ]);
      expect(yield* memory.read(WS, "repos/web.md")).toBe("two\n");
      expect(yield* memory.remove(WS, "repos/web.md")).toMatchObject({ action: "delete" });
      expect((yield* Effect.flip(memory.read(WS, "repos/web.md")))._tag).toBe("NotFound");
      expect(store.kept.get(WS)!.history.map((each) => each.content)).toEqual(["one\n", "two\n"]);
      expect([...store.auths]).toEqual([`Bearer ${TOKEN}`]);
      expect(existsSync(join(dir, "orchestration", WS))).toBe(false);
    }),
  );

  it.live("holds a change to the rules memory on the disk has", () =>
    Effect.gen(function* () {
      const { store, memory } = yield* setUp;
      yield* memory.write(WS, "standing-decisions.md", "Merge when green.\n");
      const changes = store.calls.filter((call) => call.startsWith("POST")).length;
      const refused = [
        memory.write(WS, "../out.md", "x"),
        memory.write(WS, "big.md", "x".repeat(33 * 1024)),
        memory.write(WS, "Standing-Decisions.md", "x"),
        memory.write(WS, "standing-decisions.md/more.md", "x"),
        memory.modify(
          WS,
          "standing-decisions.md",
          () => Effect.succeed({ content: "x", result: undefined }),
          { asWorker: true },
        ),
        memory.remove(WS, "MEMORY.md", { asWorker: true }),
        memory.restore(WS, "7"),
      ];
      for (const each of refused) expect((yield* Effect.flip(each))._tag).toBe("InvalidState");
      expect((yield* Effect.flip(memory.restore(WS, "0007")))._tag).toBe("NotFound");
      expect(store.calls.filter((call) => call.startsWith("POST")).length).toBe(changes);

      yield* memory.modify(
        WS,
        "MEMORY.md",
        (current) =>
          Effect.succeed({
            content: appendEntry(current, "- [[note]]: what a worker found"),
            result: undefined,
          }),
        { asWorker: true },
      );
      expect(yield* memory.index(WS)).toContain("what a worker found (added by a worker)");
      yield* memory.write(WS, "mine.md", "---\nprivate: true\n---\nonly mine\n");
      expect((yield* memory.listForWorker(WS)).files.map((file) => file.path)).not.toContain(
        "mine.md",
      );
      expect((yield* Effect.flip(memory.readForWorker(WS, "mine.md")))._tag).toBe("NotFound");
    }),
  );

  it.live("sees a change made elsewhere, and works its own out again rather than undo it", () =>
    Effect.gen(function* () {
      const { store, memory } = yield* setUp;
      yield* memory.write(WS, "log.md", "a\n");
      changedElsewhere(store, "log.md", "a\nfrom elsewhere\n");
      expect(yield* memory.read(WS, "log.md")).toBe("a\nfrom elsewhere\n");
      store.before = () => changedElsewhere(store, "log.md", "a\nfrom elsewhere\nagain\n");
      const seen: Array<string | undefined> = [];
      const { revision } = yield* memory.modify(WS, "log.md", (current) =>
        Effect.sync(() => {
          seen.push(current);
          return { content: appendEntry(current, "mine"), result: undefined };
        }),
      );
      expect(seen).toHaveLength(2);
      const text = "a\nfrom elsewhere\nagain\nmine\n";
      expect(yield* memory.read(WS, "log.md")).toBe(text);
      expect(revision).toBe(memoryRevision(text));

      store.before = () => changedElsewhere(store, "log.md", "newer\n");
      const stale = yield* Effect.flip(
        memory.remove(WS, "log.md", {
          check: (current) =>
            current === text ? Effect.void : Effect.fail(new InvalidState({ message: "stale" })),
        }),
      );
      expect(stale.message).toBe("stale");
      expect(yield* memory.read(WS, "log.md")).toBe("newer\n");
    }),
  );

  it.live("makes a change once when its answer is lost", () =>
    Effect.gen(function* () {
      const { store, memory } = yield* setUp;
      yield* memory.write(WS, "log.md", "a\n");
      const add = memory.modify(WS, "log.md", (current) =>
        Effect.succeed({ content: appendEntry(current, "b"), result: undefined }),
      );
      store.cut = { made: true, times: 1 };
      yield* add;
      expect(yield* memory.read(WS, "log.md")).toBe("a\nb\n");
      store.cut = { made: false, times: 1 };
      yield* add;
      expect(yield* memory.read(WS, "log.md")).toBe("a\nb\nb\n");
    }),
  );

  it.live("says so rather than add a line twice when a change that seemed lost landed late", () =>
    Effect.gen(function* () {
      const { store, memory } = yield* setUp;
      yield* memory.write(WS, "log.md", "a\n");
      store.cut = { made: false, times: 1 };
      store.before = () => {
        store.before = () => {
          changedElsewhere(store, "log.md", "a\nb\n");
          changedElsewhere(store, "other.md", "theirs\n");
        };
      };
      const lost = yield* Effect.flip(
        memory.modify(WS, "log.md", (current) =>
          Effect.succeed({ content: appendEntry(current, "b"), result: undefined }),
        ),
      );
      expect(lost.message).toContain("may or may not");
      expect(yield* memory.read(WS, "log.md")).toBe("a\nb\n");
    }),
  );

  it.live("reads the last copy while the store is away, and never calls memory empty", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      yield* memory.write(WS, "log.md", "a\n");
      store.status = 503;
      const asked = store.calls.length;
      for (let i = 0; i < 5; i++) expect(yield* memory.read(WS, "log.md")).toBe("a\n");
      expect(store.calls.length).toBe(asked + 1);
      expect((yield* Effect.flip(memory.write(WS, "log.md", "b\n")))._tag).toBe("FsError");
      const cold = yield* over(store, dir);
      for (const ask of [cold.index(WS), cold.list(WS), cold.snapshot(WS), cold.init(WS)]) {
        const error = yield* Effect.flip(ask);
        expect(error._tag).toBe("FsError");
        expect(error.message).toContain("can't be reached");
        expect(error.message).not.toContain(TOKEN);
      }
      const boot = bootContext({ memoryIndex: { unreadable: "no answer" }, charterLines: [] });
      expect(boot.at(-1)).toContain("no answer");
      expect(boot.join("\n")).not.toContain("Your memory is empty");
      store.status = 404;
      expect((yield* Effect.flip(cold.index(WS)))._tag).toBe("FsError");
      store.status = undefined;
      expect(yield* cold.read(WS, "log.md")).toBe("a\n");
    }),
  );

  it.live("adopts, prunes, restores and reads versions as the disk does", () =>
    Effect.gen(function* () {
      const { memory } = yield* setUp;
      yield* memory.write(WS, "log.md", "a\n");
      const before = yield* memory.snapshot(WS);
      const source = {
        dreamId: DreamId.make("dream-0001"),
        mode: "review" as const,
        summary: "Tidy",
      };
      const basedOn = { basedOn: before.version, basedOnDigest: memorySnapshotDigest(before) };
      yield* memory.write(WS, "log.md", "b\n");
      const set = [{ path: "MEMORY.md", content: "# Index\n" }];
      expect((yield* Effect.flip(memory.adopt(WS, set, basedOn))).message).toContain("changed");
      expect((yield* Effect.flip(memory.adopt(WS, set, { basedOn: "0009" }))).message).toContain(
        "0009",
      );
      const now = yield* memory.snapshot(WS);
      const made = yield* memory.adopt(WS, set, {
        basedOn: now.version,
        basedOnDigest: memorySnapshotDigest(now),
        source,
      });
      expect(made).toBe("0002");
      expect(yield* memory.versions(WS)).toMatchObject([
        { version: "0001", files: 2, current: false },
        { version: "0002", files: 1, current: true, basedOn: "0001", source },
      ]);
      expect(yield* memory.readVersion(WS, "0001", "log.md")).toBe("b\n");
      yield* memory.restore(WS, "0001");
      expect(yield* memory.currentVersion(WS)).toBe("0001");
      expect(yield* memory.read(WS, "log.md")).toBe("b\n");
      for (let i = 0; i < MEMORY_VERSIONS_KEEP + 3; i++) yield* memory.adopt(WS, set);
      const kept = yield* memory.versions(WS);
      expect(kept).toHaveLength(MEMORY_VERSIONS_KEEP + 1);
      expect(kept.at(-1)).toMatchObject({ version: "0025", current: true });
      expect((yield* Effect.flip(memory.readVersion(WS, "0001", "log.md")))._tag).toBe("NotFound");
    }),
  );
});

const filled = (dir: string) =>
  Effect.gen(function* () {
    const disk = yield* onDisk(dir);
    yield* disk.write(WS, "log.md", "old\n");
    yield* disk.write(WS, "log.md", "a\n");
    yield* disk.adopt(WS, [
      { path: "MEMORY.md", content: "# Index\n" },
      { path: "repos/web.md", content: "web\n" },
    ]);
    yield* disk.write(WS, "repos/web.md", "web two\n");
    return disk;
  });

const carrying = (store: Store, dir: string, memory: OrchestrationMemoryShape, had: string[]) =>
  carryAll(
    { url: store.url, token: TOKEN },
    join(dir, "orchestration"),
    {
      getSettings: Effect.succeed({ ...SETTINGS, hosting: { enabled: true } }),
      listWorkspaces: Effect.sync(() =>
        had.map((id) => ({ workspace: { id } }) as unknown as WorkspaceState),
      ),
    },
    memory,
    "5 millis",
  );
const toldTimes = (store: Store, times: number) =>
  Effect.gen(function* () {
    while (store.moves.length < times) yield* Effect.sleep("5 millis");
    yield* Effect.sleep("50 millis");
  });

describe("memory that was on the disk", () => {
  it.live("moves whole to the store the first time it is used, and stays where it was", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      const disk = yield* filled(dir);
      expect(yield* memory.read(WS, "repos/web.md")).toBe("web two\n");
      expect(yield* memory.list(WS)).toEqual(yield* disk.list(WS));
      expect(yield* memory.versions(WS)).toEqual(yield* disk.versions(WS));
      expect(yield* memory.snapshot(WS)).toEqual(yield* disk.snapshot(WS));
      expect(yield* memory.readVersion(WS, "0001", "log.md")).toBe("a\n");
      expect(store.kept.get(WS)!.history).toMatchObject([
        { path: "log.md", content: "old\n" },
        { path: "repos/web.md", content: "web\n" },
      ]);
      yield* memory.write(WS, "repos/web.md", "web three\n");
      expect(yield* disk.read(WS, "repos/web.md")).toBe("web two\n");
      expect(yield* (yield* over(store, dir)).read(WS, "repos/web.md")).toBe("web three\n");
    }),
  );

  it.live("shows nothing of a move that stopped part-way, and finishes it later", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      yield* filled(dir);
      store.cut = { made: false, times: 3 };
      expect((yield* Effect.flip(memory.list(WS)))._tag).toBe("FsError");
      expect(shown(store.kept.get(WS))).toBeNull();
      expect((yield* memory.list(WS)).map((file) => file.path)).toEqual([
        "MEMORY.md",
        "repos/web.md",
      ]);
    }),
  );

  it.live("leaves on the disk an old version it can't read, and moves the rest", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      yield* filled(dir);
      const old = join(dir, "orchestration", WS, "versions", "0001", "log.md");
      linkSync(old, join(dir, "linked.md"));
      expect(yield* memory.read(WS, "repos/web.md")).toBe("web two\n");
      expect([...store.kept.get(WS)!.versions.keys()]).toEqual(["0002"]);
    }),
  );

  it.live("is not started afresh when it can't be read", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      mkdirSync(join(dir, "orchestration", WS), { recursive: true });
      writeFileSync(join(dir, "orchestration", WS, "CURRENT"), "0003\n");
      expect((yield* Effect.flip(memory.init(WS))).message).toContain("0003");
      expect(shown(store.kept.get(WS))).toBeNull();
    }),
  );

  it.live("stays the memory in use while hosted features are off", () =>
    Effect.gen(function* () {
      const { store, dir } = yield* setUp;
      let on = false;
      const memory = yield* over(store, dir, () => on);
      yield* memory.write(WS, "log.md", "disk\n");
      expect(store.calls).toEqual([]);
      const file = join(dir, "orchestration", WS, "versions", "0001", "log.md");
      expect(readFileSync(file, "utf8")).toBe("disk\n");
      on = true;
      expect(yield* memory.read(WS, "log.md")).toBe("disk\n");
      expect(store.calls.length).toBeGreaterThan(0);
    }),
  );

  it.live("moves a removed workspace's memory once the store knows it was removed", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      const disk = yield* filled(dir);
      yield* disk.write("ws-removed", "log.md", "kept\n");
      mkdirSync(join(dir, "orchestration", "ws-empty"), { recursive: true });
      yield* Effect.forkScoped(carrying(store, dir, memory, [WS, "ws-new"]));
      yield* toldTimes(store, 2);
      expect(store.moves).toEqual([
        { workspaces: [WS, "ws-new"], unmoved: ["ws-removed"] },
        { workspaces: [WS, "ws-new"], unmoved: [] },
      ]);
      expect(store.keptWhenTold[0]).not.toContain("ws-removed");
      expect(shown(store.kept.get("ws-removed"))?.files).toContainEqual(
        expect.objectContaining({ path: "log.md", content: "kept\n" }),
      );
      expect(yield* disk.read("ws-removed", "log.md")).toBe("kept\n");
    }),
  );

  it.live("leaves a removed workspace's memory on the disk of a store that doesn't take it", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      store.takesRemoved = false;
      const disk = yield* filled(dir);
      yield* disk.write("ws-removed", "log.md", "kept\n");
      yield* Effect.forkScoped(carrying(store, dir, memory, [WS]));
      yield* toldTimes(store, 1);
      expect(store.moves).toEqual([{ workspaces: [WS], unmoved: ["ws-removed"] }]);
      expect(store.kept.has("ws-removed")).toBe(false);
    }),
  );

  it.live("tells the store when a workspace is removed later", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      yield* filled(dir);
      const had = [WS, "ws-new"];
      yield* Effect.forkScoped(carrying(store, dir, memory, had));
      yield* toldTimes(store, 1);
      had.shift();
      yield* toldTimes(store, 2);
      expect(store.moves).toEqual([
        { workspaces: [WS, "ws-new"], unmoved: [] },
        { workspaces: ["ws-new"], unmoved: [] },
      ]);
    }),
  );

  it.live("tells the store of a workspace made while memory was moving", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      yield* filled(dir);
      const had = [WS];
      const versions: OrchestrationMemoryShape["versions"] = (id) =>
        Effect.tap(memory.versions(id), () =>
          Effect.sync(() => (had.includes("ws-made") ? undefined : had.push("ws-made"))),
        );
      yield* Effect.forkScoped(carrying(store, dir, { ...memory, versions }, had));
      yield* toldTimes(store, 1);
      expect(store.moves).toEqual([{ workspaces: [WS, "ws-made"], unmoved: [] }]);
    }),
  );

  it.live("says which memory it could not move, and moves the rest", () =>
    Effect.gen(function* () {
      const { store, dir, memory } = yield* setUp;
      yield* filled(dir);
      mkdirSync(join(dir, "orchestration", "ws-broken"), { recursive: true });
      writeFileSync(join(dir, "orchestration", "ws-broken", "CURRENT"), "0003\n");
      yield* Effect.forkScoped(carrying(store, dir, memory, [WS, "ws-broken"]));
      yield* toldTimes(store, 1);
      expect(store.moves).toEqual([{ workspaces: [WS, "ws-broken"], unmoved: ["ws-broken"] }]);
      expect(shown(store.kept.get(WS))).not.toBeNull();
    }),
  );
});
