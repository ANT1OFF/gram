// A question's copies belong to it once it is saved, whatever happens to the call that saved it;
// and copies from other machines stream to disk, a few at a time, before any of them is read.
import { describe, expect, it } from "@effect/vitest";
import { isInside } from "@gram/git";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { SHARED_ABSENT } from "@gram/contracts/server";
import { createHash } from "node:crypto";
import { REMOTE_PART_DEADLINE } from "../embedding/reply-files.ts";
import { sharedTree } from "../shared/tree.ts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { MemoryQuestion, WorkerQuestion, WorkspaceId } from "@gram/contracts";
import type { HostFileReads } from "../host/file-reads.ts";
import type { HostFiles } from "../host/files.ts";
import { COPIES_MAX, COPIES_PER_HOST_MAX, copyFromMachine, type PlacedMachine } from "./brought.ts";
import { newCopyBatch, settleUnclaimed, UNCLAIMED } from "./copy-batch.ts";
import { BROUGHT_FOLDER, inCopyBatch, placedPath, type ThreadPlaces } from "./places.ts";
import { savedQuestionNames } from "./saved-questions.ts";

const PART = 8;

/** A worktree on another machine whose host answers parts, each read waiting on `gate` when set. */
const setup = Effect.gen(function* () {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-copy-limits-")));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );
  const worktree = join(dir, "there", "repo");
  const here = join(dir, "here", "ws-1");
  mkdirSync(worktree, { recursive: true });
  mkdirSync(here, { recursive: true });
  const content = Buffer.from("0123456789abcdefghijklmn"); // three parts of PART bytes
  const reads: Array<{ readonly path: string; readonly offset: number }> = [];
  const machineOf = (
    id: string,
    gate?: (offset: number) => Effect.Effect<void>,
  ): PlacedMachine => ({
    id,
    name: id,
    files: {} as HostFiles,
    reads: {
      partsContained: true,
      partsSecretsHeld: true,
      scope: (path: string, roots: ReadonlyArray<string>) =>
        Effect.succeed(isAbsolute(path) ? path : join(roots[0]!, path)),
      part: ((path: string, _roots: ReadonlyArray<string>, _outside: unknown, offset: number) =>
        Effect.gen(function* () {
          reads.push({ path, offset });
          if (gate !== undefined) yield* gate(offset);
          return {
            path,
            size: content.length,
            mtime: 1,
            data: content.subarray(offset, offset + PART).toString("base64"),
          };
        })) as HostFileReads["part"],
    } as unknown as HostFileReads,
  });
  const placesOn = (machine: PlacedMachine): ThreadPlaces => ({
    roots: [worktree],
    shared: { here, there: undefined, inStep: Effect.void },
    machine,
    secrets: [],
  });
  return { dir, worktree, here, content, reads, machineOf, placesOn };
});

const filesIn = (dir: string): Array<string> =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? filesIn(join(dir, entry.name)) : [join(dir, entry.name)],
      )
    : [];

describe("a question's copies, once it is saved", () => {
  it.effect("stay when the call that saved the question is cancelled", () =>
    Effect.gen(function* () {
      const { worktree, here, machineOf, placesOn } = yield* setup;
      const places = placesOn(machineOf("box"));
      const saved: Array<string> = [];
      const wasSaved = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const named = (published: string) =>
        Effect.sync(() => saved.some((path) => isInside(published, path)));
      const fiber = yield* inCopyBatch(
        places,
        (batch) => placedPath(places, join(worktree, "notes.md"), "file", batch),
        (path) =>
          Effect.gen(function* () {
            saved.push(path);
            yield* Deferred.succeed(wasSaved, undefined);
            yield* Deferred.await(finish);
            return path;
          }),
        () => true,
        named,
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(wasSaved);
      // Cancelled after the question was saved: before this change its copy was removed. The
      // cancellation waits for the saving call to finish.
      const cancelling = yield* Fiber.interrupt(fiber).pipe(Effect.forkScoped);
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(cancelling);
      expect(saved).toHaveLength(1);
      expect(existsSync(saved[0]!)).toBe(true);
      expect(filesIn(join(here, BROUGHT_FOLDER)).some((path) => path.endsWith(UNCLAIMED))).toBe(
        false,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("stay when recording fails after the question was saved, and go when it wasn't", () =>
    Effect.gen(function* () {
      const { worktree, here, machineOf, placesOn } = yield* setup;
      const places = placesOn(machineOf("box"));
      const saved: Array<string> = [];
      const named = (published: string) =>
        Effect.sync(() => saved.some((path) => isInside(published, path)));
      const attempt = (save: boolean) =>
        inCopyBatch(
          places,
          (batch) => placedPath(places, join(worktree, "notes.md"), "file", batch),
          (path) =>
            Effect.suspend(() => {
              if (save) saved.push(path);
              return Effect.fail("the digest after it failed");
            }),
          () => true,
          named,
        ).pipe(Effect.flip);
      yield* attempt(true);
      expect(existsSync(saved[0]!)).toBe(true);
      yield* attempt(false);
      const copies = filesIn(join(here, BROUGHT_FOLDER)).filter(
        (path) => !path.endsWith(UNCLAIMED),
      );
      expect(copies).toEqual([saved[0]]);
    }).pipe(Effect.scoped),
  );

  it.effect("are settled as the server starts: claimed when saved, removed when not", () =>
    Effect.gen(function* () {
      const { here } = yield* setup;
      const attachments = join(here, BROUGHT_FOLDER);
      const saved = "00000000-0000-4000-8000-000000000001";
      const neverSaved = "00000000-0000-4000-8000-000000000002";
      const longClaimed = "00000000-0000-4000-8000-000000000003";
      for (const [id, marked] of [
        [saved, true],
        [neverSaved, true],
        [longClaimed, false],
        ["not-a-batch", true],
      ] as const) {
        mkdirSync(join(attachments, id, "box"), { recursive: true });
        writeFileSync(join(attachments, id, "box", "v1.html"), "<!doctype html>");
        if (marked) writeFileSync(join(attachments, id, UNCLAIMED), "");
      }
      yield* settleUnclaimed(attachments, (published) => Effect.succeed(published.endsWith(saved)));
      // A folder that isn't a batch is never touched, marked or not.
      expect(readdirSync(attachments).toSorted()).toEqual(
        [saved, longClaimed, "not-a-batch"].toSorted(),
      );
      expect(existsSync(join(attachments, saved, UNCLAIMED))).toBe(false);
      // Nor is anything through a link where attachments/ should be.
      const elsewhere = join(here, "..", "elsewhere");
      mkdirSync(join(elsewhere, neverSaved), { recursive: true });
      writeFileSync(join(elsewhere, neverSaved, UNCLAIMED), "");
      const linked = join(here, "linked");
      symlinkSync(elsewhere, linked);
      yield* settleUnclaimed(linked, () => Effect.succeed(false));
      expect(existsSync(join(elsewhere, neverSaved))).toBe(true);
    }).pipe(Effect.scoped),
  );
});

describe("copies from other machines", () => {
  it.effect("are admitted a few at a time, refused before anything is read from the machine", () =>
    Effect.gen(function* () {
      const { worktree, here, reads, machineOf } = yield* setup;
      writeFileSync(join(worktree, "notes.md"), "x");
      const open = yield* Deferred.make<void>();
      const held = (id: string) => machineOf(id, () => Deferred.await(open));
      const place = { root: here, folder: BROUGHT_FOLDER };
      const copy = (machine: PlacedMachine) =>
        copyFromMachine(machine, join(worktree, "notes.md"), [worktree], "file", place);
      const running = [];
      for (let n = 0; n < COPIES_PER_HOST_MAX; n++)
        running.push(yield* Effect.forkScoped(copy(held("box"))));
      yield* Effect.yieldNow;
      const readsBefore = reads.length;
      // One more from the same machine: refused, and nothing more is read from it.
      expect((yield* copy(held("box")).pipe(Effect.flip)).message).toMatch(
        /already copying 2 files from box/,
      );
      // Others from other machines, up to the limit for all of them; then one more is refused.
      for (let n = COPIES_PER_HOST_MAX; n < COPIES_MAX; n++) {
        running.push(yield* Effect.forkScoped(copy(held(`box-${n}`))));
      }
      yield* Effect.yieldNow;
      expect((yield* copy(held("other")).pipe(Effect.flip)).message).toMatch(/already copying/);
      expect(reads.filter((read) => read.offset === 0).length).toBeLessThanOrEqual(
        readsBefore + COPIES_MAX,
      );
      yield* Deferred.succeed(open, undefined);
      for (const fiber of running) yield* Fiber.join(fiber);
      // Once they are done, a copy is admitted again.
      yield* copy(machineOf("box"));
    }).pipe(Effect.scoped),
  );

  it.effect("are written to disk part by part, never held whole in memory", () =>
    Effect.gen(function* () {
      const { worktree, here, content, machineOf } = yield* setup;
      const before = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const machine = machineOf("box", (offset) =>
        offset === 2 * PART
          ? Effect.andThen(Deferred.succeed(before, undefined), Deferred.await(resume))
          : Effect.void,
      );
      const batch = newCopyBatch(here, BROUGHT_FOLDER);
      const fiber = yield* copyFromMachine(
        machine,
        join(worktree, "notes.md"),
        [worktree],
        "file",
        { root: here, folder: BROUGHT_FOLDER },
        batch,
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(before);
      // Two parts have arrived, and both are on disk before the third is read.
      const staged = filesIn(batch.stage).filter((path) => !path.endsWith(UNCLAIMED));
      expect(staged).toHaveLength(1);
      expect(statSync(staged[0]!).size).toBe(2 * PART);
      yield* Deferred.succeed(resume, undefined);
      yield* Fiber.join(fiber);
      expect(statSync(staged[0]!).size).toBe(content.length);
    }).pipe(Effect.scoped),
  );

  it.effect("are a saved question's when a worker's or the orchestrator's names one of them", () =>
    Effect.gen(function* () {
      const published = "/data/shared/ws-1/attachments/0b6d";
      const names = (
        workers: ReadonlyArray<Partial<WorkerQuestion>>,
        own: ReadonlyArray<Partial<MemoryQuestion>>,
        readable = true,
      ) =>
        savedQuestionNames({
          ledger: () =>
            readable
              ? Effect.succeed({ questions: workers as ReadonlyArray<WorkerQuestion> })
              : Effect.fail("unreadable"),
          memoryQuestions: { list: () => Effect.succeed(own as ReadonlyArray<MemoryQuestion>) },
        })("ws-1" as WorkspaceId, published);
      expect(yield* names([], [])).toBe(false);
      expect(yield* names([{ refs: [`${published}/box/notes.md`] }], [])).toBe(true);
      expect(
        yield* names([], [{ options: [{ label: "A", preview: `${published}/box/v1.html#a` }] }]),
      ).toBe(true);
      expect(yield* names([{ mock: "/data/shared/ws-1/attachments/0b6d-other/v1.html" }], [])).toBe(
        false,
      );
      // A store that can't be read never lets a copy go.
      expect(yield* names([], [], false)).toBe(true);
    }),
  );

  it.effect(
    "let the sync and other copies go on while a host stalls, and give up at the deadline",
    () =>
      Effect.gen(function* () {
        const { worktree, here, machineOf } = yield* setup;
        const stalled = machineOf("stuck", () => Effect.never);
        const place = {
          root: here,
          folder: BROUGHT_FOLDER,
          quota: { maxBytes: 2 ** 20, maxFiles: 50 },
        };
        const copying = yield* copyFromMachine(
          stalled,
          join(worktree, "notes.md"),
          [worktree],
          "file",
          place,
        ).pipe(Effect.flip, Effect.forkScoped);
        yield* TestClock.adjust("1 second");
        // The host hasn't answered: the shared folder's sync still places a file, and a copy from
        // another machine still completes. Before this change both waited on the stalled copy's lock.
        const synced = Buffer.from("synced");
        const placed = yield* sharedTree(here).write({
          path: "notes/synced.md",
          offset: 0,
          data: synced.toString("base64"),
          size: synced.length,
          mtimeMs: 1_000,
          sha256: createHash("sha256").update(synced).digest("hex"),
          ifMatch: SHARED_ABSENT,
        });
        expect(placed).toEqual({ placed: true });
        yield* copyFromMachine(
          machineOf("other"),
          join(worktree, "notes.md"),
          [worktree],
          "file",
          place,
        );
        // At the deadline the stalled copy gives up, and its slot is free again.
        yield* TestClock.adjust(REMOTE_PART_DEADLINE);
        const refused = yield* Fiber.join(copying);
        expect(refused.message).toMatch(/didn't send a part of .*notes.md within 30 seconds/);
        for (let n = 0; n < COPIES_PER_HOST_MAX; n++) {
          yield* copyFromMachine(
            machineOf("stuck"),
            join(worktree, "notes.md"),
            [worktree],
            "file",
            place,
          );
        }
      }).pipe(Effect.scoped),
  );
});
