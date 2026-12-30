import { type GramUIMessage, type OwnWords, ThreadId, type WorkspaceId } from "@gram/contracts";
import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ActingPerson } from "../embedding/person.ts";
import { TurnAnswers } from "../runtime/turn-answers.ts";
import { SqlClient, type SqlError } from "../platform/unstable.ts";
import type { ThreadStoreShape } from "./thread-store.ts";
import {
  type makeThreadWordRows,
  makeThreadWordsStore,
  type ThreadWordsStore,
  wordsOfMessage,
} from "./thread-words.ts";

/**
 * Whose words something holds, as a key: a signed-in person, all a thread holds, what a thread's own
 * agent said (`ofOwn`), or `NOBODY_KNOWN`. A release from before `ofOwn` reads that as nobody known.
 */
export type WordsSource = string;

/** Words nobody can be told to have written. */
export const NOBODY_KNOWN: WordsSource = "";

export const ofPerson = (person: string | undefined): WordsSource =>
  person === undefined ? NOBODY_KNOWN : `person:${person}`;

export const ofThread = (thread: string): WordsSource => `thread:${thread}`;

/**
 * What the agent of `thread` said or set itself. It counts as all that thread holds, but against the
 * thread itself not at all, nor against it as its worker reports back (`WordsFields.ownWords`).
 */
export const ofOwn = (thread: string): WordsSource => `own:${thread}`;

/** `sources` as a notice of Gram's to the thread `to` carries them (`WordsFields`). */
export const carrying = (sources: Iterable<WordsSource>, to: ThreadId | undefined) => {
  const wordsFrom = new Set<ThreadId>();
  const own = new Set<ThreadId>();
  const wordsBy = new Set<string | null>();
  for (const source of sources)
    if (source.startsWith("thread:")) wordsFrom.add(ThreadId.make(source.slice(7)));
    else if (source.startsWith("own:")) own.add(ThreadId.make(source.slice(4)));
    else wordsBy.add(source.startsWith("person:") ? source.slice(7) : null);
  if (to !== undefined) own.delete(to);
  return {
    wordsFrom: [...wordsFrom],
    ...(own.size === 0 ? {} : { ownWords: [...own].map((of) => ({ of })) }),
    ...(wordsBy.size === 0 ? {} : { wordsBy: [...wordsBy] }),
  };
};

/** What the agent of `thread` says now, as the message or notice that takes it to a worker carries it. */
export const ownWordsNow = (store: Pick<ThreadStoreShape, "threadWords">, thread: ThreadId) =>
  Effect.map(store.threadWords(thread), (held) => ({ ownWords: [{ of: thread, held }] as const }));

/**
 * Whose words a message to a worker carries that `thread`'s agent sends now, as `own` where the
 * worker is its own. `copied` are whose words Gram itself put in: another worker's question, a
 * person's answer to it, the user's messages, a footer. They count as theirs and never as the agent's.
 */
export const wordsSent = (
  thread: ThreadId,
  copied: Iterable<WordsSource>,
  own: OwnWords | undefined,
) => {
  const { ownWords = [], ...theirs } = carrying(copied, thread);
  const all = own === undefined ? ownWords : [own, ...ownWords];
  return { ...theirs, ...(all.length === 0 ? {} : { ownWords: all }) };
};

/** Whose words `message` brings, as sources. Text from outside isn't among them. */
export const sourcesOfMessage = (message: GramUIMessage): ReadonlyArray<WordsSource> => {
  const { people = [], threads = [], own = [] } = wordsOfMessage(message) ?? {};
  return [...people.map(ofPerson), ...threads.map(ofThread), ...own.map(({ of }) => ofOwn(of))];
};

/**
 * Whose words came into the thread's open turn, which its agent may put into something it sets for
 * later. The whole thread's where it has none.
 */
export const wordsOfOpenTurn = (
  store: Pick<ThreadStoreShape, "lastTurn" | "turnMessages">,
  threadId: ThreadId,
): Effect.Effect<ReadonlyArray<WordsSource>> =>
  Effect.gen(function* () {
    const turn = yield* store.lastTurn(threadId);
    if (turn === undefined || turn.endedAt !== undefined) return [ofThread(threadId)];
    const sources = new Set<WordsSource>();
    for (const message of yield* store.turnMessages(threadId, turn.id))
      for (const source of sourcesOfMessage(message)) sources.add(source);
    for (const person of (yield* TurnAnswers).of(turn.id)) sources.add(ofPerson(person));
    return [...sources];
  });

/** Whose words an agent's tool brings to a workspace whose orchestrator is `holder`. */
export const wordsOfCaller = (
  store: Pick<ThreadStoreShape, "lastTurn" | "turnMessages">,
  caller: ThreadId,
  holder: ThreadId | undefined,
): Effect.Effect<ReadonlyArray<WordsSource>> =>
  caller === holder ? wordsOfOpenTurn(store, caller) : Effect.succeed([ofThread(caller)]);

/**
 * Whose words a change to a workspace holds where they aren't those of the person who makes it
 * (`ActingPerson`): an agent's tool says its thread's, also where a person said yes to its card, and
 * Gram's own code nobody's (`[]`).
 */
export const ChangeHolds = Context.Reference<ReadonlyArray<WordsSource> | undefined>(
  "@gram/server/ChangeHolds",
  { defaultValue: () => undefined },
);

/** `change` as one whose words nobody can be told to have written, as of what came from another server. */
export const byNobodyKnown = <A, E, R>(change: Effect.Effect<A, E, R>) =>
  Effect.provideService(change, ChangeHolds, [NOBODY_KNOWN]);

/** Whose words the change being made to a workspace holds. With neither, nobody can tell. */
export const changeHolds: Effect.Effect<ReadonlyArray<WordsSource>> = Effect.gen(function* () {
  return (yield* ChangeHolds) ?? [ofPerson(yield* ActingPerson)];
});

/**
 * `workspace_acts`: whose words last changed each workspace, a new `act` each time, so a digest can
 * say whose came since the one before it. A workspace from before this holds what its orchestrator's
 * thread does. `words_for_later`: whose words something holds that is told later or again; `before:` a
 * workspace, those of its texts from before this, by the thread its orchestrator had then.
 * `removed_texts`: who wrote what a workspace no longer says, by a hash of it.
 */
export const wordsSources = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workspace_acts (
    workspace_id TEXT NOT NULL,
    source TEXT NOT NULL,
    act TEXT NOT NULL,
    PRIMARY KEY (workspace_id, source)
  )`;
  yield* sql`INSERT INTO workspace_acts (workspace_id, source, act)
    SELECT id, COALESCE('thread:' || orchestrator_thread_id, ''), 'before' FROM workspaces`;
  yield* sql`CREATE TABLE words_for_later (key TEXT PRIMARY KEY, sources TEXT NOT NULL)`;
  yield* sql`CREATE TABLE removed_texts (
    workspace_id TEXT NOT NULL,
    hash TEXT NOT NULL,
    sources TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, hash)
  )`;
  yield* sql`INSERT INTO words_for_later (key, sources)
    SELECT 'before:' || id, json_array(COALESCE('thread:' || orchestrator_thread_id, ''))
      FROM workspaces`;
});

const Sources = Schema.fromJsonString(Schema.Array(Schema.String));
/** `sources` as a row keeps them. */
export const sourcesIn = (stored: string | undefined): ReadonlyArray<WordsSource> | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(Sources)(stored));

/** The rows of both, inside the caller's transaction. */
export const makeWordsSourceRows = (sql: SqlClient.SqlClient) => ({
  act: (workspaceId: WorkspaceId, sources: ReadonlyArray<WordsSource>) =>
    Effect.forEach(
      sources,
      (source) => sql`INSERT INTO workspace_acts (workspace_id, source, act)
        VALUES (${workspaceId}, ${source}, ${randomUUID()})
        ON CONFLICT (workspace_id, source) DO UPDATE SET act = excluded.act`,
      { discard: true },
    ),
  /** For a workspace about to be written for the first time. */
  begin: (workspaceId: WorkspaceId, sources: ReadonlyArray<WordsSource>) =>
    Effect.forEach(
      sources,
      (source) => sql`INSERT INTO workspace_acts (workspace_id, source, act)
        SELECT ${workspaceId}, ${source}, ${randomUUID()}
        WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE id = ${workspaceId})
        ON CONFLICT (workspace_id, source) DO UPDATE SET act = excluded.act`,
      { discard: true },
    ),
  acts: (
    workspaceId: WorkspaceId,
  ): Effect.Effect<Readonly<Record<WordsSource, string>>, SqlError> =>
    Effect.map(
      sql<{ source: string; act: string }>`SELECT source, act FROM workspace_acts
        WHERE workspace_id = ${workspaceId}`,
      (rows) => Object.fromEntries(rows.map(({ source, act }) => [source, act])),
    ),
  keep: (key: string, sources: ReadonlyArray<WordsSource>) =>
    sql`INSERT INTO words_for_later (key, sources) VALUES (${key}, ${JSON.stringify(sources)})
      ON CONFLICT (key) DO UPDATE SET sources = excluded.sources`.pipe(Effect.asVoid),
  kept: (key: string): Effect.Effect<ReadonlyArray<WordsSource> | undefined, SqlError> =>
    Effect.map(
      sql<{ sources: string }>`SELECT sources FROM words_for_later WHERE key = ${key}`,
      ([row]) => sourcesIn(row?.sources),
    ),
  drop: (key: string) => sql`DELETE FROM words_for_later WHERE key = ${key}`.pipe(Effect.asVoid),
});

/** What `ThreadStore` has of these, and of whose words are in a thread. */
export interface WordsSourceStore extends ThreadWordsStore {
  /**
   * Records whose words change the workspace now, both before the change and once it is done, so a
   * digest in between or after it names them.
   */
  noteWorkspaceAct(
    workspaceId: WorkspaceId,
    sources: ReadonlyArray<WordsSource>,
  ): Effect.Effect<void>;
  /** By source, a mark that is another one after each of its acts. */
  workspaceActs(workspaceId: WorkspaceId): Effect.Effect<Readonly<Record<WordsSource, string>>>;
  /** Whose words something told later or again holds (`wakeWords`); `undefined` drops it. */
  keepWordsFor(key: string, sources: ReadonlyArray<WordsSource> | undefined): Effect.Effect<void>;
  wordsKeptFor(key: string): Effect.Effect<ReadonlyArray<WordsSource> | undefined>;
}

export const makeWordsSourceStore = (
  sql: SqlClient.SqlClient,
  rows: ReturnType<typeof makeWordsSourceRows>,
  threadRows: ReturnType<typeof makeThreadWordRows>,
): WordsSourceStore => ({
  ...makeThreadWordsStore(sql, threadRows),
  noteWorkspaceAct: (workspaceId, sources) =>
    sources.length === 0
      ? Effect.void
      : sql.withTransaction(rows.act(workspaceId, sources)).pipe(Effect.orDie),
  workspaceActs: (workspaceId) => Effect.orDie(rows.acts(workspaceId)),
  keepWordsFor: (key, sources) =>
    Effect.orDie(sources === undefined ? rows.drop(key) : rows.keep(key, sources)),
  wordsKeptFor: (key) => Effect.orDie(rows.kept(key)),
});

/** The key of a wake in `words_for_later`, where the texts of workspaces are too (`workspace-texts.ts`). */
export const wakeWords = (id: string) => `wake:${id}`;
