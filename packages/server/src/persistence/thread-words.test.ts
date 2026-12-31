import { describe, expect, it } from "@effect/vitest";
import type { GramUIMessage, MessageMetadata, Thread, ThreadId, TurnId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlClient } from "../platform/unstable.ts";
import { clonedTestStore } from "./test-database.ts";
import { ThreadStore } from "./thread-store.ts";
import { anotherPersonWrote, othersWrote, wordsOfMessage } from "./thread-words.ts";

const T1 = "t1" as ThreadId;
const T2 = "t2" as ThreadId;
const CLEAN = { people: [], unknown: false, writers: [], untold: false };
const UNKNOWN = { people: [], unknown: true, writers: [], untold: true };
const by = (...people: string[]) => ({ people, unknown: false, writers: people, untold: false });
const byAndUnknown = (...people: string[]) => ({ ...by(...people), unknown: true, untold: true });

const said = (id: string, metadata: MessageMetadata, parts: ReadonlyArray<unknown> = []) =>
  ({ id, role: "user", parts, metadata }) as unknown as GramUIMessage;

const make = (id: ThreadId, more: Partial<Thread> = {}) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
    return yield* store.insertThread({
      id,
      projectId: project.id,
      title: "words",
      userNamed: false,
      model: { agent: "claude", model: "opus" },
      mode: "default",
      checkout: { kind: "main", path: "/work/repo" },
      labels: [],
      pinned: false,
      parked: false,
      unread: false,
      createdAt: 1,
      lastActivityAt: 1,
      ...more,
    } as unknown as Thread);
  });

const withStore = <A, E>(effect: Effect.Effect<A, E, ThreadStore | SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(clonedTestStore.pipe(Layer.orDie)));

describe("whose words a message brings", () => {
  it.each([
    ["a person's own", { author: "user", sentBy: "ada" }, [], { people: ["ada"], threads: [] }],
    ["one nobody signed in for", { author: "user" }, [], { people: [undefined], threads: [] }],
    [
      "a person's own that quotes others",
      { author: "user", sentBy: "ada", quotesOthers: true },
      [],
      { people: ["ada", undefined], threads: [] },
    ],
    [
      "one a person sent of another thread's words",
      { author: "user", sentBy: "ada", wordsFrom: [T2] },
      [],
      { people: ["ada"], threads: [T2] },
    ],
    [
      "another thread's that quotes others",
      { wordsFrom: [T2], quotesOthers: true },
      [],
      { people: [undefined], threads: [T2] },
    ],
    [
      "one from a conversation outside",
      { author: "user", sentBy: "ada" },
      [{ type: "data-conversation" }],
      { outside: [undefined] },
    ],
    [
      "a person's own that quotes GitHub",
      { author: "user", sentBy: "ada", quotesOthers: true, fromOutside: true },
      [],
      { people: ["ada"], outside: [undefined], threads: [] },
    ],
    [
      "one nobody signed in for that quotes GitHub",
      { author: "user", quotesOthers: true, fromOutside: true },
      [],
      { people: [undefined], outside: [undefined], threads: [] },
    ],
    [
      "another thread's that quotes an event",
      { wordsFrom: [T2], quotesOthers: true, fromOutside: true },
      [],
      { people: [], outside: [undefined], threads: [T2] },
    ],
    ["a notice from GitHub", { author: "server", fromOutside: true }, [], { outside: [undefined] }],
    ["a notice that says nothing of it", { author: "server" }, [], { people: [undefined] }],
    [
      "a notice of Gram's own words",
      { author: "server", wordsFrom: [] },
      [],
      { people: [], threads: [] },
    ],
    ["another thread's", { wordsFrom: [T2] }, [], { people: [], threads: [T2] }],
    ["one from before this was kept", {}, [], { people: [undefined] }],
  ] as const)("%s", (_, metadata, parts, words) => {
    expect(wordsOfMessage(said("m", metadata, parts))).toEqual(words);
  });
});

describe("whose words are in a thread", () => {
  it.effect("start with nobody's, and only grow, whatever is taken out again", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(T1);
        expect(yield* store.threadWords(T1)).toEqual(CLEAN);
        yield* store.upsertMessage(T1, said("m1", { author: "user", sentBy: "ada" }));
        yield* store.upsertMessage(T1, said("m2", { author: "server", wordsFrom: [] }));
        const adas = yield* store.threadWords(T1);
        expect(adas).toEqual(by("ada"));
        expect([othersWrote(adas, "ada"), othersWrote(adas, "bo")]).toEqual([false, true]);
        yield* store.upsertMessage(T1, said("m3", { author: "user", sentBy: "bo" }));
        yield* store.truncateMessagesFrom(T1, "m1");
        expect(yield* store.threadWords(T1)).toEqual(by("ada", "bo"));
        yield* store.addThreadWords(T1, { people: [undefined] });
        expect(yield* store.threadWords(T1)).toEqual(byAndUnknown("ada", "bo"));
      }),
    ),
  );

  it.effect("carry on from the thread that sent them, as far as it had them by then", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(T1);
        yield* make(T2);
        yield* store.upsertMessage(T2, said("m1", { author: "user", sentBy: "bo" }));
        yield* store.upsertMessage(T1, said("m2", { wordsFrom: [T2] }));
        yield* store.addThreadWords(T2, { people: ["cy"] });
        yield* store.upsertMessage(T1, said("m2", { wordsFrom: [T2] }));
        expect(yield* store.threadWords(T1)).toEqual(by("bo"));
        yield* store.upsertMessage(T1, said("m3", { wordsFrom: ["t-gone" as ThreadId] }));
        expect(yield* store.threadWords(T1)).toEqual(byAndUnknown("bo"));
      }),
    ),
  );

  it.effect("tell a person who wrote here from what came from outside", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(T1);
        yield* store.upsertMessage(T1, said("m1", { author: "user", sentBy: "ada" }));
        yield* store.addThreadWords(T1, { outside: [undefined, "slack:U7"] });
        const outside = yield* store.threadWords(T1);
        expect(outside).toEqual({
          people: ["ada", "slack:U7"],
          unknown: true,
          writers: ["ada"],
          untold: false,
        });
        expect(othersWrote(outside, "ada")).toBe(false);
        expect(othersWrote(outside, "bo")).toBe(true);

        yield* make(T2);
        yield* store.upsertMessage(T2, said("m2", { wordsFrom: [T1] }));
        expect(yield* store.threadWords(T2)).toEqual(outside);

        yield* store.addThreadWords(T1, { people: ["slack:U7"] });
        expect(othersWrote(yield* store.threadWords(T1), "ada")).toBe(true);
        yield* store.addThreadWords(T2, { people: [undefined] });
        const untold = yield* store.threadWords(T2);
        expect(othersWrote(untold, "ada")).toBe(true);
        expect(anotherPersonWrote(untold, "ada")).toBe(false);
        expect(anotherPersonWrote(yield* store.threadWords(T1), "ada")).toBe(true);
      }),
    ),
  );

  it.effect("may be another person's where a record from before that can't say", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const sql = yield* SqlClient.SqlClient;
        yield* make(T1);
        yield* sql`UPDATE thread_words SET words = '{"people":["ada"],"unknown":true}'`;
        expect(yield* store.threadWords(T1)).toEqual(byAndUnknown("ada"));
        yield* sql`UPDATE thread_words SET words = '{"people":["ada"],"unknown":false}'`;
        expect(yield* store.threadWords(T1)).toEqual(by("ada"));
        yield* store.addThreadWords(T1, { outside: [undefined] });
        yield* store.startTurn(T1, "now" as TurnId, 1);
        expect(othersWrote(yield* store.threadWords(T1), "ada")).toBe(false);
        yield* sql`INSERT INTO turns (id, thread_id, started_at) VALUES ('older', ${T1}, 2)`;
        expect(othersWrote(yield* store.threadWords(T1), "ada")).toBe(true);
      }),
    ),
  );

  it.effect("are told apart for the orchestrator that started a worker, and for no other", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const spawnedBy = { threadId: T2, feature: "f" };
        yield* make(T2);
        yield* store.addThreadWords(T2, { people: ["bo", undefined] });
        const worker = yield* make(T1, { spawnedBy });
        const own = { author: "server", wordsFrom: [], ownWords: [{ of: T2 }] } as const;
        yield* store.upsertMessage(T1, said("m1", own));
        expect(yield* store.threadWords(T1)).toEqual(byAndUnknown("bo"));
        expect(yield* store.threadWords(T1, "t3" as ThreadId)).toEqual(byAndUnknown("bo"));
        const told = Effect.map(store.threadWords(T1, T2), (words) => othersWrote(words, "ada"));
        expect(yield* told).toBe(false);
        // Its own wake says no more than it holds, and he is in the record already as he writes.
        yield* store.addThreadWords(T1, { threads: [T1] });
        expect(yield* told).toBe(false);
        yield* store.updateThread(T1, (thread) => ({ ...thread, title: "Renamed" }));
        expect(yield* told).toBe(false);
        yield* store.addThreadWords(T1, { people: ["bo"] });
        expect((yield* store.threadWords(T1, T2)).writers).toEqual(["bo"]);
        // Another thread's own words count, and so does all of it once it was another's worker.
        yield* store.addThreadWords(T1, { own: [{ of: "gone" as ThreadId }] });
        expect((yield* store.threadWords(T1, T2)).untold).toBe(true);
        yield* store.insertThread({ ...worker, id: "t4" as ThreadId });
        yield* store.upsertMessage("t4" as ThreadId, said("m1", own));
        for (const holder of [{ ...spawnedBy, threadId: T1 }, spawnedBy])
          yield* store.updateThread("t4" as ThreadId, (thread) => ({
            ...thread,
            spawnedBy: holder,
          }));
        expect(yield* store.threadWords("t4" as ThreadId, T2)).toEqual(byAndUnknown("bo"));
      }),
    ),
  );

  it.effect(
    "aren't told apart in a worker that carries on an older session, or runs elsewhere",
    () =>
      withStore(
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const spawnedBy = { threadId: T2, feature: "f" };
          const own = { own: [{ of: T2, held: byAndUnknown("bo") }] };
          yield* make(T1, { spawnedBy, agentSessionId: "older" });
          yield* store.addThreadWords(T1, own);
          expect((yield* store.threadWords(T1, T2)).writers).toEqual(["bo"]);
          const there = {
            workspaceId: "w",
            workspace: "There",
            threadId: "t",
            server: "elsewhere",
          };
          const sentTo = { ...there, origin: "https://elsewhere.example", state: "running", at: 1 };
          yield* make("t3" as ThreadId, { spawnedBy, sentTo } as unknown as Partial<Thread>);
          yield* store.addThreadWords("t3" as ThreadId, own);
          expect((yield* store.threadWords("t3" as ThreadId, T2)).writers).toEqual(["bo"]);
        }),
      ),
  );

  it.effect(
    "may be another person's after a turn under a release that couldn't tell them apart",
    () =>
      withStore(
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const sql = yield* SqlClient.SqlClient;
          const others = Effect.map(store.threadWords(T1), (words) => othersWrote(words, "ada"));
          const olderTurn = (id: string, at: number) =>
            sql`INSERT INTO turns (id, thread_id, started_at, words_kept) VALUES (${id}, ${T1}, ${at}, 1)`;
          yield* make(T1);
          yield* olderTurn("before", 1);
          yield* sql`UPDATE thread_words SET words = '{"people":["ada"],"unknown":false}'`;
          yield* store.addThreadWords(T1, { outside: [undefined, "slack:U7"] });
          yield* store.startTurn(T1, "now" as TurnId, 2);
          expect(yield* others).toBe(false);
          // It takes in what nobody can place, and leaves the record, which says unknown already.
          yield* olderTurn("rolled-back", 3);
          expect(yield* others).toBe(true);
          yield* store.addThreadWords(T1, { people: ["ada"], outside: ["slack:U8"] });
          expect(yield* others).toBe(true);
        }),
      ),
  );

  it.effect("may be another person's after such a turn in a thread that is closed now", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const sql = yield* SqlClient.SqlClient;
        yield* make(T1);
        yield* store.addThreadWords(T1, { people: ["ada"], outside: [undefined] });
        yield* sql`INSERT INTO turns (id, thread_id, started_at, words_kept)
          VALUES ('rolled-back', ${T1}, 1, 1)`;
        yield* store.closeThread(T1, 2);
        expect(yield* store.listTurns(T1)).toEqual([]);
        expect(othersWrote(yield* store.threadWords(T1), "ada")).toBe(true);
      }),
    ),
  );

  it.effect("carry on into a fork", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(T1);
        yield* store.upsertMessage(T1, said("m1", { author: "user", sentBy: "ada" }));
        yield* store.upsertMessage(T1, said("m2", { author: "user", sentBy: "bo" }));
        yield* make(T2);
        yield* store.copyMessages(T1, T2, "m1");
        expect(yield* store.threadWords(T2)).toEqual(by("ada", "bo"));
      }),
    ),
  );

  it.effect("are somebody unknown's where it carries on an agent session from before it", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(T1, { agentSessionId: "older" });
        expect(yield* store.threadWords(T1)).toEqual(UNKNOWN);
      }),
    ),
  );

  it.effect("are kept while the thread is closed", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const thread = yield* make(T1);
        yield* store.startTurn(T1, "turn" as TurnId, 1);
        yield* store.upsertMessage(T1, said("m1", { author: "user", sentBy: "bo" }));
        yield* store.closeThread(T1, 2);
        yield* store.insertThread(thread);
        yield* store.restoreClosedHistory(T1);
        expect(yield* store.threadWords(T1)).toEqual(by("bo"));
      }),
    ),
  );

  it.effect("go with a thread deleted for good, and stay with a live one", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        yield* make(T1);
        yield* store.addThreadWords(T1, { people: ["bo"] });
        yield* store.eraseClosed(T1);
        expect(yield* store.threadWords(T1)).toEqual(by("bo"));
        yield* store.closeThread(T1, 2);
        yield* store.eraseClosed(T1);
        expect(yield* store.threadWords(T1)).toEqual(UNKNOWN);
      }),
    ),
  );

  it.effect(
    "are somebody unknown's too where there is no record of them, or an unreadable one",
    () =>
      withStore(
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const sql = yield* SqlClient.SqlClient;
          expect(yield* store.threadWords("t-none" as ThreadId)).toEqual(UNKNOWN);
          const thread = yield* make(T1);
          for (const broken of ["", "{", "{}", '{"people":[1],"unknown":false}', "null"]) {
            yield* sql`UPDATE thread_words SET words = ${broken}`;
            expect(yield* store.threadWords(T1), broken).toEqual(UNKNOWN);
          }
          yield* store.addThreadWords(T1, { people: ["ada"] });
          expect(yield* store.threadWords(T1)).toEqual(byAndUnknown("ada"));

          yield* sql`DELETE FROM thread_words`;
          yield* store.insertThread(thread);
          expect(yield* store.threadWords(T1)).toEqual(UNKNOWN);
          yield* store.upsertMessage(T1, said("m1", { author: "user", sentBy: "ada" }));
          yield* sql`DELETE FROM thread_words`;
          yield* store.closeThread(T1, 2);
          yield* store.insertThread(thread);
          yield* store.restoreClosedHistory(T1);
          expect(yield* store.threadWords(T1)).toEqual(UNKNOWN);
        }),
      ),
  );

  it.effect("are somebody unknown's too after a turn under a release that didn't keep them", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const sql = yield* SqlClient.SqlClient;
        yield* make(T1);
        yield* store.startTurn(T1, "now" as TurnId, 1);
        expect(yield* store.threadWords(T1)).toEqual(CLEAN);
        yield* sql`INSERT INTO turns (id, thread_id, started_at) VALUES ('older', ${T1}, 2)`;
        expect(yield* store.threadWords(T1)).toEqual(UNKNOWN);
      }),
    ),
  );

  it.effect("outlive a restart", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "gram-words-"));
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true })));
      const file = join(dir, "gram.db");
      yield* Effect.gen(function* () {
        yield* make(T1);
        yield* (yield* ThreadStore).addThreadWords(T1, { people: ["ada", undefined] });
      }).pipe(Effect.provide(ThreadStore.layerSqlite(file)));
      const words = yield* Effect.flatMap(ThreadStore, (store) => store.threadWords(T1)).pipe(
        Effect.provide(ThreadStore.layerSqlite(file)),
      );
      expect(words).toEqual(byAndUnknown("ada"));
    }),
  );
});
