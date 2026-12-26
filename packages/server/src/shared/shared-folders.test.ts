import { HostId, HostUnavailable, type Thread, ThreadId, WorkspaceId } from "@gram/contracts";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
/** A sync round still writing as a test ends makes one pass of a recursive delete fail. */
const RACING_DELETE = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const;

afterEach(() => rm(dir, RACING_DELETE));

const folders = (
  connected: boolean,
  options: {
    slowWrites?: (path: string) => boolean;
    slowReads?: (path: string) => boolean;
    slowMs?: number;
    firstCopy?: Duration.Input;
    flushSends?: Duration.Input;
    flushGivesUp?: Duration.Input;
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
        ? Effect.sleep(options.slowMs ?? 300).pipe(Effect.andThen(plain.write(workspaceId, write)))
        : plain.write(workspaceId, write),
    read: (workspaceId: WorkspaceId, path: string, offset: number, length: number) =>
      options.slowReads?.(path)
        ? Effect.sleep(300).pipe(Effect.andThen(plain.read(workspaceId, path, offset, length)))
        : plain.read(workspaceId, path, offset, length),
  };
  const get = (id: HostId) =>
    connected && id === REMOTE
      ? Effect.succeed({ id, shared } as unknown as WorkerHost)
      : Effect.fail(new HostUnavailable({ hostId: id, message: "away" }));
  return makeSharedFolders(
    join(dir, "data"),
    { get },
    options.every ?? "20 millis",
    {
      round: "10 seconds",
      firstCopy: options.firstCopy ?? "10 seconds",
      ...(options.flushSends === undefined ? {} : { flushSends: options.flushSends }),
      ...(options.flushGivesUp === undefined ? {} : { flushGivesUp: options.flushGivesUp }),
    },
    { steps: options.steps ?? 200, within: "20 seconds" },
  );
};

const has = (root: string, path: string) =>
  stat(join(root, path)).then(
    () => true,
    () => false,
  );

/** Waits for what the disk does in its own time, while the test clock stands still. */
const eventually = (check: () => unknown) =>
  Effect.promise(() => vi.waitFor(check, { timeout: 10_000, interval: 5 }));

/** The same, the test clock moving on a round's interval at each look. */
const eventuallyAsTimePasses = (check: () => unknown) =>
  TestClock.testClockWith((clock) =>
    eventually(async () => {
      await Effect.runPromise(clock.adjust("20 millis"));
      await check();
    }),
  );

const evidenceThere = async (path: string) => {
  const there = await Promise.all([1, 2, 3, 4, 5].map((n) => has(path, `evidence/shot-${n}.png`)));
  return there.filter(Boolean).length;
};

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
          // One interval passes, so one round has to bring it.
          yield* TestClock.adjust("20 millis");
          yield* eventually(async () =>
            expect(await readFile(join(own!, "report.md"), "utf8")).toBe("from there"),
          );
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("opens a newly joined machine's first session without waiting for the whole folder", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const asked: string[] = [];
          const f = yield* folders(true, {
            slowWrites: (path) => path.startsWith("evidence/") && asked.push(path) > 0,
            firstCopy: "500 millis",
          });
          const own = yield* f.folderOf(WS);
          yield* Effect.promise(async () => {
            await mkdir(join(own!, "evidence"));
            for (const n of [1, 2, 3, 4, 5])
              await writeFile(join(own!, "evidence", `shot-${n}.png`), "x".repeat(4096 * n));
            await writeFile(join(own!, "notes.md"), "read me first");
          });
          const opening = yield* Effect.forkScoped(f.forSession(threadOn(REMOTE)));
          yield* eventually(() => expect(asked).toHaveLength(1));
          // Five slow copies would hold it 1.5 s; it waits only the first copy's 500 ms.
          yield* TestClock.adjust("499 millis");
          expect(opening.pollUnsafe()).toBeUndefined();
          yield* TestClock.adjust("1 millis");
          const path = yield* Fiber.join(opening);
          expect(yield* Effect.promise(() => evidenceThere(path!))).toBeLessThan(5);
          // The notes went before any evidence, so they are there when the session starts.
          expect(yield* Effect.promise(() => readFile(join(path!, "notes.md"), "utf8"))).toBe(
            "read me first",
          );
          // The rest follows in the background.
          yield* eventuallyAsTimePasses(async () => expect(await evidenceThere(path!)).toBe(5));
          expect(
            yield* Effect.promise(() => readFile(join(path!, "evidence", "shot-5.png"), "utf8")),
          ).toHaveLength(4096 * 5);
        }),
      ).pipe(Effect.provide(TestClock.layer())),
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

  it("ends the round under way at its next step when a stop's flush asks, and sends the machine's files", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // Twenty files that take 300 ms each to reach the machine: one six-second round.
          const asked: string[] = [];
          const f = yield* folders(true, {
            slowWrites: (path) => asked.push(path) > 0,
            firstCopy: "100 millis",
          });
          const own = yield* f.folderOf(WS);
          yield* Effect.promise(async () => {
            await mkdir(join(own!, "evidence"));
            for (let n = 0; n < 20; n += 1)
              await writeFile(join(own!, "evidence", `shot-${n}.png`), `shot ${n}`);
          });
          const opening = yield* Effect.forkScoped(f.forSession(threadOn(REMOTE)));
          yield* eventually(() => expect(asked).toHaveLength(1));
          yield* TestClock.adjust("100 millis");
          const path = yield* Fiber.join(opening);
          // The next round is under way once it asks to write, its listings done.
          yield* TestClock.adjust("20 millis");
          yield* eventually(() => expect(asked).toHaveLength(2));
          yield* Effect.promise(() => writeFile(join(path!, "report.md"), "from there"));
          const flushing = yield* Effect.forkScoped(f.flush(REMOTE), { startImmediately: true });
          // Time for the one file under way, and none for the nineteen after it.
          yield* TestClock.adjust("300 millis");
          expect(yield* Fiber.join(flushing)).toBe(0);
          expect(yield* Effect.promise(() => readFile(join(own!, "report.md"), "utf8"))).toBe(
            "from there",
          );
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("counts a stop's flush time from when it is asked, waiting for the round under way included", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          // A file that takes 1.5 s to reach the machine holds the lock for most of the 2 s the
          // flush has; each of the machine's files then takes 300 ms to read.
          const asked: string[] = [];
          const reads: string[] = [];
          const f = yield* folders(true, {
            slowWrites: (path) => path.startsWith("evidence/") && asked.push(path) > 0,
            slowReads: (path) => path.startsWith("up/") && reads.push(path) > 0,
            slowMs: 1500,
            firstCopy: "10 millis",
            flushSends: "2 seconds",
          });
          const own = yield* f.folderOf(WS);
          yield* Effect.promise(async () => {
            await mkdir(join(own!, "evidence"));
            for (let n = 0; n < 3; n += 1)
              await writeFile(join(own!, "evidence", `shot-${n}.png`), `shot ${n}`);
          });
          const opening = yield* Effect.forkScoped(f.forSession(threadOn(REMOTE)));
          yield* eventually(() => expect(asked).toHaveLength(1));
          yield* TestClock.adjust("10 millis");
          const path = yield* Fiber.join(opening);
          // The next round is under way once it asks to write, its listings done.
          yield* TestClock.adjust("20 millis");
          yield* eventually(() => expect(asked).toHaveLength(2));
          yield* Effect.promise(async () => {
            await mkdir(join(path!, "up"));
            for (let n = 0; n < 10; n += 1)
              await writeFile(join(path!, "up", `r-${n}.md`), `r${n}`);
          });
          const flushing = yield* Effect.forkScoped(f.flush(REMOTE), { startImmediately: true });
          yield* TestClock.adjust("1500 millis");
          // Counted from when it was asked: files start at 1.5 s and 1.8 s, and none at 2.1 s.
          for (const sent of [1, 2]) {
            yield* eventually(() => expect(reads).toHaveLength(sent));
            yield* TestClock.adjust("300 millis");
          }
          expect(yield* Fiber.join(flushing)).toBe(8);
        }),
      ).pipe(Effect.provide(TestClock.layer())),
    );
  });

  it("gives up on a stop's flush in time to say so, a file still under way", async () => {
    let reading!: () => void;
    const read = new Promise<void>((resolve) => {
      reading = resolve;
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const f = yield* folders(true, {
            every: "1 hour",
            slowReads: () => {
              reading();
              return true;
            },
            flushSends: "100 millis",
            flushGivesUp: "500 millis",
          });
          const own = yield* f.folderOf(WS);
          const path = yield* f.forSession(threadOn(REMOTE));
          // Each 4 MiB part of the file takes 300 ms to read: 1.2 s for all four.
          yield* Effect.promise(() =>
            writeFile(join(path!, "big.bin"), Buffer.alloc(16 * 1024 * 1024)),
          );
          const flushing = yield* Effect.forkScoped(f.flush(REMOTE));
          yield* Effect.promise(() => read);
          yield* TestClock.adjust("500 millis");
          expect(yield* Fiber.join(flushing)).toBeUndefined();
          expect(yield* Effect.promise(() => has(own!, "big.bin"))).toBe(false);
        }),
      ).pipe(Effect.provide(TestClock.layer())),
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
      Effect.scoped(Effect.flatMap(folders(true), (f) => f.forSession(threadOn(REMOTE)))).pipe(
        Effect.provide(TestClock.layer()),
      ),
    );
    expect(await readFile(join(dir, "host", WS, "work", "w-39.md"), "utf8")).toBe("w39");
    // The same machine id resumes on a new disk: its mirror is somewhere new and empty.
    const path = await Effect.runPromise(
      Effect.scoped(
        Effect.flatMap(folders(true, { hostRoot: join(dir, "new-disk") }), (f) =>
          f.forSession(threadOn(REMOTE)),
        ),
      ).pipe(Effect.provide(TestClock.layer())),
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
            await rm(path!, RACING_DELETE);
            // The machine's sync may already have made it again: replaced either way.
            await mkdir(path!, { recursive: true });
          });
          yield* eventuallyAsTimePasses(async () =>
            expect(await readFile(join(path!, "work", "w-7.md"), "utf8")).toBe("w7"),
          );
        }),
      ).pipe(Effect.provide(TestClock.layer())),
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
      Effect.scoped(Effect.flatMap(folders(true), (f) => f.forSession(threadOn(REMOTE)))).pipe(
        Effect.provide(TestClock.layer()),
      ),
    );
    for (let n = 0; n < 40; n += 1)
      expect(await readFile(join(own, "work", `w-${n}.md`), "utf8")).toBe(`w${n}`);
    expect(await readFile(join(path!, "work", "w-39.md"), "utf8")).toBe("w39");
  });
});
