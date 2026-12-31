import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type GramUIMessage, type Thread, type ThreadStatus } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SqlClient } from "../platform/unstable.ts";
import { ServerRecords } from "../persistence/server-records.ts";
import { clonedTestDatabase } from "../persistence/test-database.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { statementObservers } from "../persistence/writer-worker.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { DAY_MS } from "../zone-time.ts";
import { cutDue, cutOldOutputs, isWorthGivingBack } from "./old-outputs.ts";

const now = Date.now();
const long = `${"a ".repeat(5_000)}ending`;
const parent = { threadId: ThreadId.make("t-parent"), feature: "f" };

const threadOf = (projectId: string, id: string, idleDays: number, spawnedBy?: typeof parent) =>
  ({
    id,
    projectId,
    title: "t",
    userNamed: false,
    model: { agent: "claude", model: "opus" },
    mode: "default",
    checkout: { kind: "main", path: "/work/repo" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: now - idleDays * DAY_MS,
    ...(spawnedBy === undefined ? {} : { spawnedBy }),
  }) as unknown as Thread;

const answered = (id: string, nested = false): GramUIMessage => ({
  id,
  role: "assistant",
  metadata: { createdAt: 1, ...(nested ? { parentToolUseId: "task" } : {}) },
  parts: [
    { type: "text", text: `said ${long}` },
    {
      type: "dynamic-tool",
      toolName: "Bash",
      toolCallId: `call-${id}`,
      state: "output-available",
      input: { command: `startword ${"b ".repeat(600)} lateword` },
      output: { stdout: long, exitCode: 0 },
    },
  ],
});

interface World {
  readonly file: string;
  readonly add: (id: string, idleDays: number, spawnedBy?: typeof parent) => Effect.Effect<Thread>;
  readonly pass: Effect.Effect<void>;
  readonly statuses: Map<string, ThreadStatus>;
  readonly visited: string[];
  readonly turn: (on: boolean) => Effect.Effect<void>;
  readonly isCut: (thread: Thread, messageId: string) => Effect.Effect<boolean>;
}

const inWorld = <A, E>(
  body: (world: World) => Effect.Effect<A, E, ThreadStore | ServerRecords | SqlClient.SqlClient>,
) =>
  Effect.gen(function* () {
    const file = yield* clonedTestDatabase;
    return yield* Effect.gen(function* () {
      const store = yield* ThreadStore;
      const records = yield* ServerRecords;
      const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
      const statuses = new Map<string, ThreadStatus>();
      const visited: string[] = [];
      const summaries = Effect.map(store.listThreads, (threads) =>
        threads.map((thread) => ({ thread, status: statuses.get(thread.id) ?? "cold" })),
      );
      const runtimes = {
        snapshot: summaries,
        working: Effect.succeed([]),
        whileAtRest: (id: string, effect: Effect.Effect<unknown>) =>
          Effect.andThen(
            Effect.sync(() => visited.push(id)),
            effect,
          ),
      } as unknown as (typeof ThreadRuntimes)["Service"];
      return yield* body({
        file,
        statuses,
        visited,
        add: (id, idleDays, spawnedBy) =>
          Effect.gen(function* () {
            const thread = threadOf(project.id, id, idleDays, spawnedBy);
            yield* store.insertThread(thread);
            yield* store.upsertMessage(thread.id, answered("own"));
            yield* store.upsertMessage(thread.id, answered("nested", true));
            return thread;
          }).pipe(Effect.orDie),
        pass: cutOldOutputs(file).pipe(
          Effect.provideService(ThreadRuntimes, runtimes),
          Effect.provideService(ThreadStore, store),
          Effect.provideService(ServerRecords, records),
          Effect.orDie,
        ),
        turn: (trimOldOutputs) =>
          store
            .updateSettings((settings) => ({ ...settings, workspaces: { trimOldOutputs } }))
            .pipe(Effect.asVoid, Effect.orDie),
        isCut: (thread, messageId) =>
          store.getMessage(thread.id, messageId).pipe(
            Effect.map((message) => {
              const [text, tool] = message?.parts ?? [];
              expect(text).toEqual(answered(messageId).parts[0]);
              const { output, ...rest } = tool as { output: { stdout: string } };
              expect({ ...rest, output: { stdout: long, exitCode: 0 } }).toEqual(
                answered(messageId).parts[1],
              );
              return output.stdout !== long;
            }),
            Effect.orDie,
          ),
      });
    }).pipe(
      Effect.provide(
        ThreadStore.layerSqlite(file, { checkpointOffLoop: true, writerOffLoop: true }).pipe(
          Layer.orDie,
        ),
      ),
    );
  }).pipe(Effect.scoped);

describe("cutting old tool outputs", () => {
  it.live("does nothing until it is turned on", () =>
    inWorld(({ add, pass, isCut }) =>
      Effect.gen(function* () {
        const old = yield* add("t-old", 90);
        yield* pass;
        expect(yield* isCut(old, "own")).toBe(false);
      }),
    ),
  );

  it.live("waits 30 days, or 2 for another thread's worker and what a subagent said", () =>
    inWorld(({ add, pass, turn, isCut, statuses }) =>
      Effect.gen(function* () {
        const ages = {
          old: yield* add("t-old", 31),
          week: yield* add("t-week", 7),
          worker: yield* add("t-worker", 3, parent),
          fresh: yield* add("t-fresh", 1, parent),
          open: yield* add("t-open", 90),
        };
        statuses.set("t-open", "idle");
        yield* turn(true);
        yield* pass;
        const cut = yield* Effect.all(
          Object.values(ages).map((thread) =>
            Effect.all([isCut(thread, "own"), isCut(thread, "nested")]),
          ),
        );
        expect(cut).toEqual([
          [true, true],
          [false, true],
          [true, true],
          [false, false],
          [false, false],
        ]);
      }),
    ),
  );

  it.live("deals with a thread once, until it is used again", () =>
    inWorld(({ add, pass, turn, visited, isCut }) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const old = yield* add("t-old", 90);
        yield* turn(true);
        yield* pass;
        yield* pass;
        expect(visited).toEqual(["t-old"]);
        yield* store.upsertMessage(old.id, answered("later"));
        yield* store.updateThread(old.id, (thread) => ({
          ...thread,
          lastActivityAt: now - 40 * DAY_MS,
        }));
        yield* pass;
        expect(visited).toEqual(["t-old", "t-old"]);
        expect(yield* isCut(old, "later")).toBe(true);
      }),
    ),
  );

  it.live("keeps what is written to a message while it is cut", () =>
    inWorld(({ add, pass, turn }) =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const old = yield* add("t-old", 90);
        yield* turn(true);
        const since = { ...answered("own"), parts: [{ type: "text" as const, text: "since" }] };
        const writes: Array<Promise<void>> = [];
        const writeOnceRead = ({ sql }: { readonly sql: string }) => {
          if (writes.length > 0 || !/SELECT rowid, seq, message/.test(sql)) return;
          writes.push(Effect.runPromise(store.upsertMessage(old.id, since).pipe(Effect.asVoid)));
        };
        statementObservers.add(writeOnceRead);
        yield* pass.pipe(
          Effect.ensuring(Effect.sync(() => statementObservers.delete(writeOnceRead))),
        );
        expect(writes).toHaveLength(1);
        yield* Effect.promise(() => Promise.all(writes));
        expect((yield* store.getMessage(old.id, "own"))?.parts).toEqual(since.parts);
      }),
    ),
  );

  it.live("leaves search every written word and the start of each input", () =>
    inWorld(({ add, pass, turn }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* add("t-old", 90);
        yield* turn(true);
        const found = (word: string) =>
          Effect.map(
            sql`SELECT m.id FROM message_search s JOIN messages m ON m.rowid = s.rowid
              WHERE message_search MATCH ${word}`,
            (rows) => rows.length,
          );
        expect(yield* Effect.all([found("startword"), found("lateword")])).toEqual([2, 2]);
        yield* pass;
        expect(
          yield* Effect.all([
            found("startword"),
            found("lateword"),
            found("ending"),
            found("Bash"),
          ]),
        ).toEqual([2, 0, 2, 2]);
      }),
    ),
  );

  it.live("shrinks the file, with search and parts still naming the same messages", () =>
    inWorld(({ add }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* ThreadStore;
        const { oldOutputs } = yield* ServerRecords;
        const [first, ...rest] = yield* Effect.all(
          Array.from({ length: 30 }, (_, n) => add(`t-${n}`, 90)),
        );
        for (const thread of rest.slice(0, 20)) yield* store.removeThread(thread.id);
        const named = sql`SELECT m.rowid, m.id, m.thread_id, s.message_id, s.thread_id AS found_in,
            (SELECT group_concat(type) FROM message_parts p WHERE p.message_rowid = m.rowid) AS parts
          FROM messages m JOIN message_search s ON s.rowid = m.rowid ORDER BY m.rowid`;
        const before = yield* named;
        const { bytes, free } = yield* oldOutputs.room;
        expect(free).toBeGreaterThan(0);
        yield* oldOutputs.giveBack;
        const after = yield* oldOutputs.room;
        expect(after.free).toBe(0);
        expect(after.bytes).toBeLessThan(bytes);
        expect(before).toHaveLength(20);
        expect(yield* named).toEqual(before);
        yield* store.upsertMessage(first!.id, answered("later"));
        expect(yield* named).toHaveLength(21);
      }),
    ),
  );
});

describe("what is due", () => {
  const thread = threadOf("p", "t", 5);
  it("is a longer cut once a thread is old enough for one", () => {
    const done = { activityAt: thread.lastActivityAt, scope: "subagents" } as const;
    expect(cutDue({ thread, status: "cold" }, undefined, now)).toBe("subagents");
    expect(cutDue({ thread, status: "cold" }, done, now)).toBeUndefined();
    expect(cutDue({ thread, status: "cold" }, done, now + 30 * DAY_MS)).toBe("all");
    expect(cutDue({ thread, status: "running" }, undefined, now + 30 * DAY_MS)).toBeUndefined();
  });
});

describe("writing the database anew", () => {
  const GB = 1024 ** 3;
  const facts = { bytes: 3 * GB, free: GB, diskFree: 7 * GB, lastUsedAt: 0, working: 0, now };
  it("waits for a quiet hour, enough to win and room on the disk", () => {
    expect(isWorthGivingBack(facts)).toBe(true);
    for (const less of [
      { free: GB / 2 },
      { bytes: GB / 8, free: GB / 16 },
      { diskFree: 5 * GB },
      { diskFree: undefined },
      { working: 1 },
      { lastUsedAt: now - 60_000 },
    ])
      expect(isWorthGivingBack({ ...facts, ...less })).toBe(false);
  });
});
