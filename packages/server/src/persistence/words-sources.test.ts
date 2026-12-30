import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";
import {
  carrying,
  makeWordsSourceRows,
  NOBODY_KNOWN,
  ofOwn,
  ofPerson,
  ofThread,
  wordsOfOpenTurn,
  wordsSources,
} from "./words-sources.ts";

const memory = SqliteClient.layer({ filename: ":memory:" });

describe("whose words a workspace holds", () => {
  it.effect("are its orchestrator's thread's, for one from before they were kept", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE workspaces (id TEXT PRIMARY KEY, orchestrator_thread_id TEXT)`;
      yield* sql`INSERT INTO workspaces VALUES ('w1', 't1'), ('w2', NULL)`;
      yield* wordsSources;
      const rows = makeWordsSourceRows(sql);
      expect(Object.keys(yield* rows.acts(WorkspaceId.make("w1")))).toEqual([ofThread("t1")]);
      expect(Object.keys(yield* rows.acts(WorkspaceId.make("w2")))).toEqual([NOBODY_KNOWN]);
    }).pipe(Effect.provide(memory)),
  );

  it.effect("keeps what a routine or a wake holds until it is dropped", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE workspaces (id TEXT PRIMARY KEY, orchestrator_thread_id TEXT)`;
      yield* wordsSources;
      const rows = makeWordsSourceRows(sql);
      expect(yield* rows.kept("wake:1")).toBeUndefined();
      yield* rows.keep("wake:1", [ofPerson("bo")]);
      yield* rows.keep("wake:1", []);
      expect(yield* rows.kept("wake:1")).toEqual([]);
      yield* rows.drop("wake:1");
      expect(yield* rows.kept("wake:1")).toBeUndefined();
    }).pipe(Effect.provide(memory)),
  );

  it("go with a notice by person, by thread and as nobody known's", () => {
    const t2 = ThreadId.make("t2");
    const sources = [ofPerson("bo"), ofThread("t1"), NOBODY_KNOWN, ofPerson("bo"), ofOwn("t1")];
    const said = { wordsFrom: [ThreadId.make("t1")], wordsBy: ["bo", null] };
    expect(carrying(sources, t2)).toEqual({ ...said, ownWords: [{ of: ThreadId.make("t1") }] });
    expect(carrying(sources, ThreadId.make("t1"))).toEqual(said);
    expect(carrying([], t2)).toEqual({ wordsFrom: [] });
  });

  it.effect("go into what an agent sets for later, as whose they came into its turn", () =>
    Effect.gen(function* () {
      const [lead, worker] = [ThreadId.make("lead"), ThreadId.make("worker")];
      const metadata = {
        author: "server",
        wordsFrom: [],
        wordsBy: ["bo"],
        ownWords: [{ of: lead }],
      };
      const store = {
        lastTurn: () => Effect.succeed({ id: "turn", startedAt: 1 }),
        turnMessages: () => Effect.succeed([{ id: "m", role: "user", parts: [], metadata }]),
      } as unknown as Parameters<typeof wordsOfOpenTurn>[0];
      expect(yield* wordsOfOpenTurn(store, worker)).toEqual([ofPerson("bo"), ofOwn("lead")]);
    }),
  );
});
