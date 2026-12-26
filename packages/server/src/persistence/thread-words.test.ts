import { describe, expect, it } from "@effect/vitest";
import type { GramUIMessage, MessageMetadata, Thread, ThreadId, TurnId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqlClient } from "../platform/unstable.ts";
import { ThreadStore } from "./thread-store.ts";
import { othersIn, wordsOfMessage } from "./thread-words.ts";

const T1 = "t1" as ThreadId;
const T2 = "t2" as ThreadId;
const CLEAN = { people: [], unknown: false };
const UNKNOWN = { people: [], unknown: true };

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
  effect.pipe(Effect.provide(ThreadStore.layerSqlite(":memory:").pipe(Layer.orDie)));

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
      { people: [undefined] },
    ],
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
        expect(adas).toEqual({ people: ["ada"], unknown: false });
        expect([othersIn(adas, "ada"), othersIn(adas, "bo")]).toEqual([false, true]);
        yield* store.upsertMessage(T1, said("m3", { author: "user", sentBy: "bo" }));
        yield* store.truncateMessagesFrom(T1, "m1");
        expect(yield* store.threadWords(T1)).toEqual({ people: ["ada", "bo"], unknown: false });
        yield* store.addThreadWords(T1, { people: [undefined] });
        expect(yield* store.threadWords(T1)).toEqual({ people: ["ada", "bo"], unknown: true });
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
        expect(yield* store.threadWords(T1)).toEqual({ people: ["bo"], unknown: false });
        yield* store.upsertMessage(T1, said("m3", { wordsFrom: ["t-gone" as ThreadId] }));
        expect(yield* store.threadWords(T1)).toEqual({ people: ["bo"], unknown: true });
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
        expect(yield* store.threadWords(T2)).toEqual({ people: ["ada", "bo"], unknown: false });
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
        expect(yield* store.threadWords(T1)).toEqual({ people: ["bo"], unknown: false });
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
        expect(yield* store.threadWords(T1)).toEqual({ people: ["bo"], unknown: false });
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
          expect(yield* store.threadWords(T1)).toEqual({ people: ["ada"], unknown: true });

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
      expect(words).toEqual({ people: ["ada"], unknown: true });
    }),
  );
});
