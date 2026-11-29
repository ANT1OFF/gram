import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkerHost } from "../host/worker-host.ts";
import { sharedOnHost } from "./host-shared.ts";
import { makeSharedFolders } from "./shared-folders.ts";

let dir: string;
const REMOTE = HostId.make("machine-1");
const WS = WorkspaceId.make("ws-1");

const threadOn = (hostId: HostId | undefined, extra: Record<string, unknown> = {}): Thread =>
  ({
    id: ThreadId.make("t-1"),
    workspaceId: WS,
    checkout: { path: "/work", ...(hostId === undefined ? {} : { hostId }) },
    ...extra,
  }) as unknown as Thread;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gram-shared-folders-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const folders = (
  connected: boolean,
  options: {
    slowWrites?: (path: string) => boolean;
    firstCopy?: Duration.Input;
    hostRoot?: string;
    every?: Duration.Input;
    steps?: number;
  } = {},
) => {
  const plain = sharedOnHost(options.hostRoot ?? join(dir, "host"));
  const shared = {
    ...plain,
    write: (workspaceId: WorkspaceId, write: Parameters<typeof plain.write>[1]) =>
      options.slowWrites?.(write.path)
        ? Effect.sleep("300 millis").pipe(Effect.andThen(plain.write(workspaceId, write)))
        : plain.write(workspaceId, write),
  };
  const get = (id: HostId) =>
    connected && id === REMOTE
      ? Effect.succeed({ id, shared } as unknown as WorkerHost)
      : Effect.fail(new HostUnavailable({ hostId: id, message: "away" }));
  return makeSharedFolders(
    join(dir, "data"),
    { get },
    options.every ?? "20 millis",
    { round: "10 seconds", firstCopy: options.firstCopy ?? "10 seconds" },
    { steps: options.steps ?? 200, within: "20 seconds" },
  );
};

const has = (root: string, path: string) =>
  stat(join(root, path)).then(
    () => true,
    () => false,
  );

describe("shared folders", () => {
  it("gives a thread on this machine the folder kept with Gram's data", async () => {
    const path = await Effect.runPromise(
      Effect.scoped(Effect.flatMap(folders(true), (f) => f.forSession(threadOn(undefined)))),
    );
    expect(path).toBe(join(dir, "data", "shared", WS));
  });

  it("gives none to a thread with no workspace, or to a memory update", async () => {
    const [solo, dream] = await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(folders(true), (f) =>
          Effect.all([
            f.forSession(threadOn(undefined, { workspaceId: undefined })),
            f.forSession(threadOn(undefined, { role: "dream" })),
          ]),
        ),
      ),
    );
    expect(solo).toBeUndefined();
    expect(dream).toBeUndefined();
  });

  it("gives a thread on another machine its mirror, in step, and keeps it so", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders(true);
          const own = yield* f.folderOf(WS);
          yield* Effect.promise(() => writeFile(join(own!, "brief.md"), "from here"));
          const path = yield* f.forSession(threadOn(REMOTE));
          expect(path).toBe(join(dir, "host", WS));
          expect(yield* Effect.promise(() => readFile(join(path!, "brief.md"), "utf8"))).toBe(
            "from here",
          );
          yield* Effect.promise(() => writeFile(join(path!, "report.md"), "from there"));
          yield* Effect.sleep("200 millis");
          expect(yield* Effect.promise(() => readFile(join(own!, "report.md"), "utf8"))).toBe(
            "from there",
          );
        }),
      ),
    );
  });

  it("opens a newly joined machine's first session without waiting for the whole folder", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders(true, {
            slowWrites: (path) => path.startsWith("evidence/"),
            firstCopy: "100 millis",
          });
          const own = yield* f.folderOf(WS);
          yield* Effect.promise(async () => {
            await mkdir(join(own!, "evidence"));
            for (const n of [1, 2, 3, 4, 5])
              await writeFile(join(own!, "evidence", `shot-${n}.png`), "x".repeat(4096 * n));
            await writeFile(join(own!, "notes.md"), "read me first");
          });
          const started = Date.now();
          const path = yield* f.forSession(threadOn(REMOTE));
          // Five slow copies would hold it 1.5 s; it waits only the first copy's 100 ms.
          expect(Date.now() - started).toBeLessThan(1000);
          // The smallest file went first, so the notes are there when the session starts.
          expect(yield* Effect.promise(() => readFile(join(path!, "notes.md"), "utf8"))).toBe(
            "read me first",
          );
          // The rest follows in the background.
          yield* Effect.sleep("2500 millis");
          expect(
            yield* Effect.promise(() => readFile(join(path!, "evidence", "shot-5.png"), "utf8")),
          ).toHaveLength(4096 * 5);
        }),
      ),
    );
  });

  it("sends a file written on the machine while its first copy is under way, before the copy ends", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // Twenty files that take 300 ms each to reach the machine: six seconds of first copy.
          const f = yield* folders(true, {
            slowWrites: () => true,
            firstCopy: "100 millis",
            steps: 3,
          });
          const own = yield* f.folderOf(WS);
          yield* Effect.promise(async () => {
            await mkdir(join(own!, "evidence"));
            for (let n = 0; n < 20; n += 1)
              await writeFile(join(own!, "evidence", `shot-${n}.png`), `shot ${n}`);
          });
          const path = yield* f.forSession(threadOn(REMOTE));
          yield* Effect.promise(async () => {
            await mkdir(join(path!, "judges"));
            await writeFile(join(path!, "judges", "verdict.md"), "approve");
          });
          let waited = 0;
          while (!(yield* Effect.promise(() => has(own!, "judges/verdict.md"))) && waited < 4000) {
            yield* Effect.sleep("20 millis");
            waited += 20;
          }
          expect(
            yield* Effect.promise(() => readFile(join(own!, "judges", "verdict.md"), "utf8")),
          ).toBe("approve");
          // The first copy is still bringing the rest.
          const arrived = yield* Effect.promise(async () => {
            let count = 0;
            for (let n = 0; n < 20; n += 1)
              if (await has(path!, `evidence/shot-${n}.png`)) count += 1;
            return count;
          });
          expect(arrived).toBeLessThan(20);
        }),
      ),
    );
  });

  it("brings a newly joined machine newer files before older ones of the same size", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders(true, { slowWrites: () => true, firstCopy: "10 millis" });
          const own = yield* f.folderOf(WS);
          const day = 86_400;
          // Written in name order, so neither name nor order of writing gives the answer away.
          const files = [
            { path: "a-oldest.md", at: 1_700_000_000 },
            { path: "b-newest.md", at: 1_700_000_000 + 3 * day },
            { path: "c-older.md", at: 1_700_000_000 + day },
            { path: "d-newer.md", at: 1_700_000_000 + 2 * day },
          ];
          yield* Effect.promise(async () => {
            for (const { path, at } of files) {
              await writeFile(join(own!, path), path);
              await utimes(join(own!, path), at, at);
            }
            // Newer than all of them, but larger than 64 KiB: it comes after the small ones.
            await writeFile(join(own!, "e-large.bin"), "x".repeat(100 * 1024));
          });
          const path = yield* f.forSession(threadOn(REMOTE));
          const order: string[] = [];
          const all = [...files.map((file) => file.path), "e-large.bin"];
          for (let waited = 0; order.length < all.length && waited < 5000; waited += 20) {
            for (const name of all)
              if (!order.includes(name) && (yield* Effect.promise(() => has(path!, name))))
                order.push(name);
            yield* Effect.sleep("20 millis");
          }
          expect(order).toEqual([
            "b-newest.md",
            "d-newer.md",
            "c-older.md",
            "a-oldest.md",
            "e-large.bin",
          ]);
        }),
      ),
    );
  });

  it("sends only the machine's own files up at a stop, deleting nothing anywhere", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders(true, { every: "1 hour" });
          const own = yield* f.folderOf(WS);
          yield* Effect.promise(() => writeFile(join(own!, "gone.md"), "agreed"));
          const path = yield* f.forSession(threadOn(REMOTE));
          expect(yield* Effect.promise(() => has(path!, "gone.md"))).toBe(true);
          yield* Effect.promise(async () => {
            await writeFile(join(path!, "report.md"), "from there");
            await writeFile(join(own!, "brief-2.md"), "from here");
            await rm(join(own!, "gone.md"));
          });
          expect(yield* f.flush(REMOTE)).toBe(0);
          expect(yield* Effect.promise(() => readFile(join(own!, "report.md"), "utf8"))).toBe(
            "from there",
          );
          expect(yield* Effect.promise(() => has(path!, "brief-2.md"))).toBe(false);
          expect(yield* Effect.promise(() => has(path!, "gone.md"))).toBe(true);
        }),
      ),
    );
  });

  it("opens a session without one when its machine is away", async () => {
    const path = await Effect.runPromise(
      Effect.scoped(Effect.flatMap(folders(false), (f) => f.forSession(threadOn(REMOTE)))),
    );
    expect(path).toBeUndefined();
  });

  it("never empties the folder here when a machine comes back under its id with an empty mirror", async () => {
    const own = join(dir, "data", "shared", WS);
    await mkdir(join(own, "work"), { recursive: true });
    for (let n = 0; n < 40; n += 1) await writeFile(join(own, "work", `w-${n}.md`), `w${n}`);
    await Effect.runPromise(
      Effect.scoped(Effect.flatMap(folders(true), (f) => f.forSession(threadOn(REMOTE)))),
    );
    expect(await readFile(join(dir, "host", WS, "work", "w-39.md"), "utf8")).toBe("w39");
    // The same machine id resumes on a new disk: its mirror is somewhere new and empty.
    const path = await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(folders(true, { hostRoot: join(dir, "new-disk") }), (f) =>
          f.forSession(threadOn(REMOTE)),
        ),
      ),
    );
    for (let n = 0; n < 40; n += 1)
      expect(await readFile(join(own, "work", `w-${n}.md`), "utf8")).toBe(`w${n}`);
    expect(await readFile(join(path!, "work", "w-39.md"), "utf8")).toBe("w39");
  });

  it("fills a mirror again when it is replaced by an empty one while the machine runs", async () => {
    const own = join(dir, "data", "shared", WS);
    await mkdir(join(own, "work"), { recursive: true });
    for (let n = 0; n < 40; n += 1) await writeFile(join(own, "work", `w-${n}.md`), `w${n}`);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders(true);
          const path = yield* f.forSession(threadOn(REMOTE));
          yield* Effect.promise(async () => {
            await rm(path!, { recursive: true, force: true });
            await mkdir(path!);
          });
          yield* Effect.sleep("500 millis");
          expect(yield* Effect.promise(() => readFile(join(path!, "work", "w-7.md"), "utf8"))).toBe(
            "w7",
          );
        }),
      ),
    );
    for (let n = 0; n < 40; n += 1)
      expect(await readFile(join(own, "work", `w-${n}.md`), "utf8")).toBe(`w${n}`);
  });

  it("takes a base written before it named the mirrors as none, so an empty mirror deletes nothing", async () => {
    const own = join(dir, "data", "shared", WS);
    await mkdir(join(own, "work"), { recursive: true });
    const files: Record<string, string> = {};
    for (let n = 0; n < 40; n += 1) {
      await writeFile(join(own, "work", `w-${n}.md`), `w${n}`);
      files[`work/w-${n}.md`] = createHash("sha256").update(`w${n}`).digest("hex");
    }
    const bases = join(dir, "data", "shared-sync", Buffer.from(REMOTE).toString("hex"));
    await mkdir(bases, { recursive: true });
    await writeFile(join(bases, `${WS}.json`), JSON.stringify(files));
    const path = await Effect.runPromise(
      Effect.scoped(Effect.flatMap(folders(true), (f) => f.forSession(threadOn(REMOTE)))),
    );
    for (let n = 0; n < 40; n += 1)
      expect(await readFile(join(own, "work", `w-${n}.md`), "utf8")).toBe(`w${n}`);
    expect(await readFile(join(path!, "work", "w-39.md"), "utf8")).toBe("w39");
  });
});
