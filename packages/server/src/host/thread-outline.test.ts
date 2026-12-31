// What the object store is given of what a message to a thread can name: the commands its agent
// reports and the files in its folders on other machines, and what is asked of a machine for it.

import { describe, expect, it } from "@effect/vitest";
import {
  type FsFilesResult,
  type HostId,
  HostUnavailable,
  type ServerEvent,
  type SlashCommand,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { OutsideCallFailed } from "../embedding/outside.ts";
import { namesResult } from "../fs/names.ts";
import { cloneIdentityOf } from "./repos.ts";
import { makeStopMarks } from "./stop-marks.ts";
import {
  OUTLINE_COMMAND_TEXT_MAX,
  OUTLINE_COMMANDS_MAX,
  OUTLINE_FILES_BYTES,
  startThreadOutlines,
  type ThreadOutlinesDeps,
} from "./thread-outline.ts";

const MACHINE = "m-1" as HostId;
const MAIN = "/clones/widgets-trees/worker";
const DOCS = "/clones/docs-trees/worker";
const COMMANDS = "changes/t-worker/commands.json";
const FILES = "changes/t-worker/files.json";

const place = (path: string, repo: string) => ({
  kind: "worktree",
  hostId: MACHINE,
  path,
  branch: "gram/worker",
  cloneIdentity: cloneIdentityOf(`https://git.example.test/acme/${repo}.git`)!,
});
const THREAD = {
  id: "t-worker" as ThreadId,
  checkout: place(DOCS, "docs"),
  currentCheckout: place(MAIN, "widgets"),
  extraCheckouts: [{ kind: "worktree", path: "/here/local" }],
} as unknown as Thread;
const COMPACT: SlashCommand = { name: "compact", description: "Free up context" };

type Record = { folders: Array<{ path: string; names: Array<string>; at: number; more?: true }> };

const world = Effect.gen(function* () {
  const objects = new Map<string, string>();
  const state = {
    on: true,
    failing: false,
    online: true,
    asked: [] as Array<string>,
    reads: [] as Array<string>,
    writes: [] as Array<string>,
    thread: THREAD as Thread | undefined,
    writing: () => {},
    disk: {
      [MAIN]: namesResult(["src/b.ts", "src/a.ts", "README.md"], 100),
      [DOCS]: namesResult(["guide.md"], 100),
    } as { [path: string]: FsFilesResult | "never" },
  };
  const events = yield* Queue.unbounded<ServerEvent>();
  const stops = makeStopMarks();
  const answer = <T>(value: () => T) =>
    Effect.suspend(() =>
      state.failing
        ? Effect.fail(
            new OutsideCallFailed({ service: "object store", status: 503, message: "down" }),
          )
        : Effect.sync(value),
    );
  let turnEnded: ((thread: Thread) => Effect.Effect<void>) | undefined;
  yield* startThreadOutlines({
    runtimes: {
      observe: (observer: { onTurnEnd: (thread: Thread) => Effect.Effect<void> }) =>
        Effect.sync(() => {
          turnEnded = observer.onTurnEnd;
        }),
    },
    hub: {
      internalEvents: (select: (event: ServerEvent) => boolean) =>
        Stream.fromQueue(events).pipe(Stream.filter(select)),
    },
    hosts: {
      stops,
      connection: (hostId: HostId) =>
        Effect.suspend(() =>
          state.online
            ? Effect.succeed({
                files: {
                  names: (path: string) =>
                    Effect.suspend(() => {
                      state.asked.push(path);
                      const found = state.disk[path]!;
                      return found === "never" ? Effect.never : Effect.succeed(found);
                    }),
                },
              })
            : Effect.fail(new HostUnavailable({ hostId, message: "That machine is offline." })),
        ),
    },
    store: {
      getThread: () =>
        Effect.suspend(() =>
          state.thread === undefined ? Effect.fail("gone") : Effect.succeed(state.thread),
        ),
    },
    objects: {
      on: Effect.sync(() => state.on),
      read: (key: string) =>
        answer(() => {
          state.reads.push(key);
          return objects.get(key);
        }),
      write: (key: string, text: string) =>
        answer(() => {
          state.writes.push(key);
          state.writing();
          objects.set(key, text);
        }),
      removeUnder: (prefix: string) =>
        Effect.sync(() => {
          for (const key of objects.keys()) if (key.startsWith(prefix)) objects.delete(key);
        }),
    },
  } as unknown as ThreadOutlinesDeps);
  const started = (...commands: Array<SlashCommand>) =>
    Queue.offer(events, {
      type: "thread.identity",
      threadId: THREAD.id,
      identity: { model: "m", commands },
    }).pipe(Effect.andThen(TestClock.adjust("1 second")));
  const saved = (branch?: string) =>
    Effect.sync(() =>
      stops.changesHeard({
        threadId: THREAD.id,
        folders: [
          {
            cwd: MAIN,
            commit: "a".repeat(40),
            pushed: true,
            at: 1,
            saved: { files: [], uncommitted: false },
            ...(branch === undefined ? {} : { branch }),
          },
        ],
      }),
    ).pipe(Effect.andThen(TestClock.adjust("1 second")));
  const ended = Effect.suspend(() => turnEnded!(THREAD)).pipe(
    Effect.andThen(TestClock.adjust("1 second")),
  );
  const read = (key: string): unknown => {
    const text = objects.get(key);
    return text === undefined ? undefined : JSON.parse(text);
  };
  return {
    objects,
    state,
    started,
    saved,
    ended,
    read,
    files: () => read(FILES) as Record | undefined,
  };
});

describe("what a message to a thread can name, in the object store", () => {
  it.effect("is kept once the session has started, the thread's own folder first", () =>
    Effect.gen(function* () {
      const { read, started, state } = yield* world;
      yield* started(COMPACT);
      expect(read(COMMANDS)).toEqual({ version: 1, commands: [COMPACT] });
      expect(read(FILES)).toEqual({
        version: 1,
        folders: [
          {
            path: MAIN,
            repository: "git.example.test/acme/widgets",
            branch: "gram/worker",
            at: 0,
            names: ["README.md", "src/", "src/a.ts", "src/b.ts"],
          },
          {
            path: DOCS,
            repository: "git.example.test/acme/docs",
            branch: "gram/worker",
            at: 0,
            names: ["guide.md"],
          },
        ],
      });
      expect(state.asked).toEqual([MAIN, DOCS]);
    }).pipe(Effect.scoped),
  );

  it.effect("is read again when the machine saved, and written only when it changed", () =>
    Effect.gen(function* () {
      const { files, read, saved, started, state } = yield* world;
      yield* started(COMPACT);
      yield* started(COMPACT);
      expect(state.asked).toHaveLength(2);
      yield* saved();
      expect(state.asked).toHaveLength(4);
      expect(state.writes.toSorted()).toEqual([COMMANDS, FILES]);
      state.disk[MAIN] = namesResult(["new.ts"], 100);
      yield* saved("tidy");
      expect(files()?.folders[0]).toMatchObject({ names: ["new.ts"], branch: "tidy" });
      expect(files()!.folders[0]!.at).toBeGreaterThan(0);
      expect(files()!.folders[1]!.at).toBe(0);
      yield* started();
      expect(read(COMMANDS)).toEqual({ version: 1, commands: [] });
    }).pipe(Effect.scoped),
  );

  it.effect("stays as it was where a folder can't be read, and holds up nothing", () =>
    Effect.gen(function* () {
      const { files, saved, started, state } = yield* world;
      yield* started(COMPACT);
      state.online = false;
      yield* saved();
      state.online = true;
      state.disk[MAIN] = "never";
      state.disk[DOCS] = namesResult(["other.md"], 100);
      yield* saved();
      yield* TestClock.adjust("1 minute");
      expect(files()?.folders.map(({ names }) => names.at(-1))).toEqual(["src/b.ts", "other.md"]);
      // What a host answers when listing took too long.
      state.disk[DOCS] = { entries: [], truncated: true };
      yield* saved();
      yield* TestClock.adjust("1 minute");
      expect(files()?.folders[1]?.names).toEqual(["other.md"]);
      state.thread = { ...THREAD, checkout: place(MAIN, "widgets") } as unknown as Thread;
      yield* saved();
      yield* TestClock.adjust("1 minute");
      expect(files()?.folders.map(({ path }) => path)).toEqual([MAIN]);
    }).pipe(Effect.scoped),
  );

  it.effect("is read back from the store only where what is remembered isn't enough", () =>
    Effect.gen(function* () {
      const { files, saved, started, state } = yield* world;
      const reads = () => state.reads.filter((key) => key === FILES).length;
      yield* started(COMPACT);
      yield* saved();
      state.disk[MAIN] = namesResult(["new.ts"], 100);
      yield* saved();
      state.online = false;
      yield* saved();
      expect(files()?.folders.map(({ names }) => names)).toEqual([["new.ts"], ["guide.md"]]);
      expect(reads()).toBe(1);
      state.online = true;
      state.disk[MAIN] = namesResult(["newer.ts"], 100);
      state.disk[DOCS] = { entries: [], truncated: true };
      yield* saved();
      expect(files()?.folders.map(({ names }) => names)).toEqual([["newer.ts"], ["guide.md"]]);
      expect(reads()).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("records a folder that takes too long without names, and asks for it less often", () =>
    Effect.gen(function* () {
      const { files, started, state } = yield* world;
      const asked = () => state.asked.filter((path) => path === MAIN).length;
      state.disk[MAIN] = "never";
      yield* started(COMPACT);
      yield* TestClock.adjust("20 seconds");
      expect(files()?.folders.map(({ names, more }) => ({ names, more }))).toEqual([
        { names: [], more: true },
        { names: ["guide.md"], more: undefined },
      ]);
      yield* started(COMPACT);
      yield* started(COMPACT);
      expect(asked()).toBe(1);
      yield* TestClock.adjust("5 minutes");
      yield* started(COMPACT);
      yield* TestClock.adjust("20 seconds");
      expect(asked()).toBe(2);
      yield* TestClock.adjust("5 minutes");
      yield* started(COMPACT);
      expect(asked()).toBe(2);
      state.disk[MAIN] = namesResult(["a.ts"], 100);
      yield* TestClock.adjust("5 minutes");
      yield* started(COMPACT);
      expect(files()?.folders[0]?.names).toEqual(["a.ts"]);
      expect(files()?.folders[0]?.more).toBeUndefined();
    }).pipe(Effect.scoped),
  );

  it.effect("gives all of a thread's folders one time to be listed in", () =>
    Effect.gen(function* () {
      const { files, started, state } = yield* world;
      const paths = Array.from({ length: 10 }, (_, n) => `/clones/r${n}`);
      for (const path of paths) state.disk[path] = "never";
      state.thread = {
        ...THREAD,
        extraCheckouts: paths.map((path) => place(path, path.slice(8))),
      } as unknown as Thread;
      yield* started(COMPACT);
      expect(files()).toBeUndefined();
      yield* TestClock.adjust("20 seconds");
      expect(files()?.folders.map(({ path }) => path)).toEqual(
        expect.arrayContaining([MAIN, DOCS]),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("is read at a turn's end only where the machine doesn't say it saved", () =>
    Effect.gen(function* () {
      const { ended, files, saved, started, state } = yield* world;
      yield* started(COMPACT);
      state.disk[MAIN] = namesResult(["new.ts"], 100);
      yield* ended;
      expect(files()?.folders[0]?.names).toEqual(["new.ts"]);
      yield* saved();
      const before = state.asked.length;
      yield* ended;
      expect(state.asked).toHaveLength(before);
    }).pipe(Effect.scoped),
  );

  it.effect("is asked for again at the session's next word when the machine wasn't there", () =>
    Effect.gen(function* () {
      const { files, started, state } = yield* world;
      state.online = false;
      yield* started(COMPACT);
      expect(files()).toBeUndefined();
      state.online = true;
      yield* started(COMPACT);
      expect(files()?.folders).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("is tried again while the store is down, without asking the machine meanwhile", () =>
    Effect.gen(function* () {
      const { files, started, state } = yield* world;
      state.failing = true;
      yield* started(COMPACT);
      yield* TestClock.adjust("10 minutes");
      expect(state.asked).toEqual([]);
      state.failing = false;
      yield* TestClock.adjust("30 seconds");
      expect(files()?.folders).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("never names a credential file, nor a folder that holds nothing else", () =>
    Effect.gen(function* () {
      const { files, started, state } = yield* world;
      state.disk[MAIN] = namesResult(
        [".env", "app/.env.local", "app/main.ts", "certs/server.pem", ".aws/config"],
        100,
      );
      yield* started();
      expect(files()?.folders[0]?.names).toEqual(["app/", "app/main.ts"]);
      expect(JSON.stringify(files())).not.toMatch(/env|pem|aws/);
    }).pipe(Effect.scoped),
  );

  it.effect("is cut to what a record may hold, and says so", () =>
    Effect.gen(function* () {
      const { files, objects, read, saved, started, state } = yield* world;
      const long = "é".repeat(100);
      state.disk[MAIN] = namesResult(
        Array.from({ length: 20_000 }, (_, n) => `${long}/${n}/${n}.ts`),
        20_000,
      );
      yield* started(
        ...Array.from({ length: OUTLINE_COMMANDS_MAX + 5 }, (_, n) => ({
          name: `c${n}`,
          description: "d".repeat(5_000),
          argumentHint: "[path]",
        })),
        { name: "x".repeat(5_000), description: "" },
      );
      const { commands } = read(COMMANDS) as { commands: Array<SlashCommand> };
      expect(commands).toHaveLength(OUTLINE_COMMANDS_MAX);
      expect(commands[0]!.description).toHaveLength(OUTLINE_COMMAND_TEXT_MAX);
      const text = objects.get(FILES)!;
      expect(Buffer.byteLength(text)).toBeLessThan(OUTLINE_FILES_BYTES + 2_000);
      expect(files()?.folders.map(({ more }) => more)).toEqual([true, undefined]);
      expect(files()?.folders[1]?.names).toEqual(["guide.md"]);
      yield* saved();
      expect(state.writes.filter((key) => key === FILES)).toHaveLength(1);
      state.disk[MAIN] = { ...namesResult(["a.ts"], 100), truncated: true };
      yield* saved();
      expect(files()?.folders.map(({ more }) => more)).toEqual([true, undefined]);
      expect(files()?.folders[0]?.names).toEqual(["a.ts"]);
    }).pipe(Effect.scoped),
  );

  it.effect("is only commands for a thread on this machine", () =>
    Effect.gen(function* () {
      const { read, started, state } = yield* world;
      state.thread = {
        ...THREAD,
        checkout: { kind: "main", path: "/here/local" },
        currentCheckout: undefined,
      } as unknown as Thread;
      yield* started(COMPACT);
      expect(read(COMMANDS)).toEqual({ version: 1, commands: [COMPACT] });
      expect(read(FILES)).toBeUndefined();
      expect(state.asked).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("is nothing with the store off, or once the thread is gone", () =>
    Effect.gen(function* () {
      const { objects, saved, started, state } = yield* world;
      state.on = false;
      yield* started(COMPACT);
      expect(state.asked).toEqual([]);
      state.on = true;
      state.writing = () => {
        state.thread = undefined;
      };
      yield* started(COMPACT);
      yield* saved();
      expect(state.writes.length).toBeGreaterThan(0);
      expect(objects.size).toBe(0);
    }).pipe(Effect.scoped),
  );
});
