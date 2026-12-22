// What the object store is given of a thread's changes on other machines: which folders, what of
// a save that is partial or fails, and what is read back once this Gram restarted.

import { describe, expect, it } from "@effect/vitest";
import type { HostId, SavedDiff, Thread, ThreadChanges, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { OutsideCallFailed } from "../embedding/outside.ts";
import { cloneIdentityOf } from "./repos.ts";
import { type HeardChanges, makeStopMarks } from "./stop-marks.ts";
import { remember } from "./stop-prepare.ts";
import { moreFilesNote } from "./stop.ts";
import {
  CHANGES_LIST_BYTES,
  CHANGES_PATCH_BYTES,
  startThreadChanges,
  storedDiffOf,
  type ThreadChangesDeps,
} from "./thread-changes.ts";

const MACHINE = "m-1" as HostId;
const MAIN = "/clones/widgets-trees/worker";
const DOCS = "/clones/docs-trees/worker";
const KEY = "changes/t-worker/changes.json";
const A = "a".repeat(40);
const B = "b".repeat(40);

const place = (path: string, repo: string) => ({
  kind: "worktree",
  hostId: MACHINE,
  path,
  cloneIdentity: cloneIdentityOf(`https://git.example.test/acme/${repo}.git`)!,
});
const THREAD = {
  id: "t-worker" as ThreadId,
  checkout: place(MAIN, "widgets"),
  extraCheckouts: [place(DOCS, "docs"), { kind: "worktree", path: "/here/local" }],
} as unknown as Thread;

const file = (path: string, patch = "@@ -1 +1 @@\n-a\n+b\n"): SavedDiff["files"][number] => ({
  path,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch,
  binary: false,
  tooLarge: false,
});
const saved = (...files: ReadonlyArray<SavedDiff["files"][number]>): SavedDiff => ({
  base: "origin/main",
  uncommitted: false,
  files,
});
const heard = (
  cwd: string,
  diff: SavedDiff,
  more: Partial<HeardChanges["folders"][number]> = {},
): HeardChanges["folders"][number] => ({
  cwd,
  commit: A,
  pushed: true,
  at: 1000,
  saved: diff,
  ...more,
});

const world = Effect.gen(function* () {
  const objects = new Map<string, string>();
  const state = {
    on: true,
    failing: 0,
    writes: 0,
    thread: THREAD as Thread | undefined,
    writing: () => {},
  };
  const stops = makeStopMarks();
  const answer = <T>(value: () => T) =>
    Effect.suspend(() => {
      if (state.failing > 0) {
        state.failing -= 1;
        return Effect.fail(
          new OutsideCallFailed({ service: "object store", status: 503, message: "down" }),
        );
      }
      return Effect.sync(value);
    });
  const deps = {
    stops,
    store: {
      getThread: () =>
        Effect.suspend(() =>
          state.thread === undefined ? Effect.fail("gone") : Effect.succeed(state.thread),
        ),
    },
    objects: {
      on: Effect.sync(() => state.on),
      read: (key: string) => answer(() => objects.get(key)),
      write: (key: string, text: string) =>
        answer(() => {
          state.writes += 1;
          state.writing();
          objects.set(key, text);
        }),
      removeUnder: (prefix: string) =>
        Effect.sync(() => {
          for (const key of objects.keys()) if (key.startsWith(prefix)) objects.delete(key);
        }),
    },
  } as unknown as ThreadChangesDeps;
  yield* startThreadChanges(deps);
  const hear = (...folders: HeardChanges["folders"]) =>
    Effect.sync(() => stops.changesHeard({ threadId: THREAD.id, folders })).pipe(
      Effect.andThen(TestClock.adjust("20 seconds")),
    );
  const kept = (): ThreadChanges | undefined => {
    const text = objects.get(KEY);
    return text === undefined ? undefined : (JSON.parse(text) as ThreadChanges);
  };
  return { objects, state, stops, deps, hear, kept };
});

describe("a thread's changes in the object store", () => {
  it.effect("keeps each folder's diff, the thread's own first, and none of this machine's", () =>
    Effect.gen(function* () {
      const { hear, kept } = yield* world;
      yield* hear(
        heard("/here/local", saved(file("no.ts"))),
        heard(DOCS, saved(file("guide.md"))),
        heard(MAIN, saved(file("a.ts")), { branch: "gram/worker", pushed: false }),
      );
      expect(kept()).toEqual({
        version: 1,
        folders: [
          {
            path: MAIN,
            repository: "git.example.test/acme/widgets",
            branch: "gram/worker",
            commit: A,
            pushed: false,
            at: 1000,
            ...saved(file("a.ts")),
          },
          {
            path: DOCS,
            repository: "git.example.test/acme/docs",
            commit: A,
            pushed: true,
            at: 1000,
            ...saved(file("guide.md")),
          },
        ],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a folder nothing was said of as it was, and drops one the thread left", () =>
    Effect.gen(function* () {
      const { hear, kept, state } = yield* world;
      yield* hear(heard(MAIN, saved(file("a.ts"))), heard(DOCS, saved(file("guide.md"))));
      yield* hear(heard(MAIN, saved(file("b.ts")), { commit: B, at: 2000 }));
      expect(kept()?.folders.map(({ path, at, files }) => [path, at, files[0]?.path])).toEqual([
        [MAIN, 2000, "b.ts"],
        [DOCS, 1000, "guide.md"],
      ]);
      state.thread = { ...THREAD, extraCheckouts: [] };
      yield* hear(heard(MAIN, saved()));
      expect(kept()?.folders.map(({ path, files }) => [path, files.length])).toEqual([[MAIN, 0]]);
    }).pipe(Effect.scoped),
  );

  it.effect("tries again while the store is down, and never drops a folder it couldn't read", () =>
    Effect.gen(function* () {
      const { hear, kept, state } = yield* world;
      yield* hear(heard(MAIN, saved(file("a.ts"))), heard(DOCS, saved(file("guide.md"))));
      state.failing = Infinity;
      yield* hear(heard(MAIN, saved(file("b.ts"))));
      yield* TestClock.adjust("1 hour");
      expect(kept()?.folders.map(({ files }) => files[0]?.path)).toEqual(["a.ts", "guide.md"]);
      state.failing = 0;
      yield* TestClock.adjust("30 seconds");
      expect(kept()?.folders.map(({ files }) => files[0]?.path)).toEqual(["b.ts", "guide.md"]);
      yield* TestClock.adjust("1 hour");
      expect(state.writes).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps what is still to be written as it closes, once, with the newest word", () =>
    Effect.gen(function* () {
      const { kept, state } = yield* Effect.gen(function* () {
        const made = yield* world;
        made.state.failing = 1;
        yield* made.hear(heard(MAIN, saved(file("a.ts"))), heard(DOCS, saved(file("guide.md"))));
        made.stops.changesHeard({ threadId: THREAD.id, folders: [heard(MAIN, saved())] });
        made.stops.changesHeard({
          threadId: THREAD.id,
          folders: [heard(MAIN, saved(file("b.ts")))],
        });
        return made;
      }).pipe(Effect.scoped);
      expect(kept()?.folders.map(({ files }) => files[0]?.path)).toEqual(["b.ts", "guide.md"]);
      expect(state.writes).toBe(1);
    }),
  );

  it.effect("leaves nothing of a thread removed while its record is written", () =>
    Effect.gen(function* () {
      const { hear, objects, state } = yield* world;
      state.writing = () => {
        state.thread = undefined;
      };
      yield* hear(heard(MAIN, saved(file("a.ts"))));
      expect(state.writes).toBe(1);
      expect(objects.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps nothing with the store off, or for a thread that is gone", () =>
    Effect.gen(function* () {
      const { hear, objects, state } = yield* world;
      state.on = false;
      yield* hear(heard(MAIN, saved(file("a.ts"))));
      state.on = true;
      state.thread = undefined;
      yield* hear(heard(MAIN, saved(file("a.ts"))));
      expect(objects.size).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect("never keeps a credential file's patch, and cuts patches past the limit", () =>
    Effect.gen(function* () {
      const { hear, kept } = yield* world;
      // Each line is four bytes as JSON.
      const large = "+x\n".repeat(Math.floor(CHANGES_PATCH_BYTES / 4) - 10);
      const renamed = { ...file("settings.txt"), status: "renamed" as const };
      yield* hear(
        heard(
          MAIN,
          saved(
            file(".env"),
            file("large.ts", large),
            { ...renamed, oldPath: ".env" },
            { ...renamed, oldPath: "notes.txt" },
            // From a host that doesn't say what a file was renamed from.
            renamed,
          ),
        ),
        heard(DOCS, saved(file("guide.md"))),
      );
      const [main, docs] = kept()!.folders;
      expect(main!.files[0]).toMatchObject({ path: ".env", patch: "", additions: 1 });
      expect(main!.files[1]!.patch).toBe(large);
      expect(main!.files.slice(2).map(({ patch }) => patch === "")).toEqual([true, false, true]);
      expect(docs!.files[0]).toMatchObject({ patch: "", tooLarge: true, additions: 1 });
      expect(docs!.note).toBeDefined();
    }).pipe(Effect.scoped),
  );

  it.effect("lists files only as far as the record may grow, and says how many it left out", () =>
    Effect.gen(function* () {
      const { hear, objects, kept } = yield* world;
      const many = Array.from({ length: 5000 }, (_, n) => file(`${"d/".repeat(300)}${n}.ts`));
      yield* hear(heard(MAIN, saved(...many)));
      const [main] = kept()!.folders;
      expect(main!.note).toBe(moreFilesNote(5000 - main!.files.length));
      expect(objects.get(KEY)!.length).toBeLessThan(
        CHANGES_PATCH_BYTES + CHANGES_LIST_BYTES + 10_000,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("reads the last save's diff back, only of the commit that was kept", () =>
    Effect.gen(function* () {
      const { deps, stops, state } = yield* world;
      const said = {
        threadId: THREAD.id,
        cwd: MAIN,
        commit: A,
        pushed: true,
        caughtUp: true,
      };
      // As a machine's keep is remembered, after a turn or as it is readied to stop.
      remember(
        { hosts: { stops } } as unknown as Parameters<typeof remember>[0],
        MACHINE,
        [said],
        [{ ...said, saved: saved(file("a.ts")) }],
        1000,
      );
      yield* TestClock.adjust("1 second");
      const restarted = makeStopMarks();
      expect(yield* storedDiffOf(deps.objects, restarted, THREAD)).toBeUndefined();
      restarted.keep(MACHINE, THREAD.id, MAIN, { commit: A, caughtUp: true });
      expect(yield* storedDiffOf(deps.objects, restarted, THREAD)).toEqual(saved(file("a.ts")));
      state.failing = 1;
      expect(yield* storedDiffOf(deps.objects, restarted, THREAD)).toBeUndefined();
      restarted.keep(MACHINE, THREAD.id, MAIN, { commit: B, caughtUp: true });
      expect(yield* storedDiffOf(deps.objects, restarted, THREAD)).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});
