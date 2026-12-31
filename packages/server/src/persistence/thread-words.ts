import type { GramUIMessage, OwnWords, Thread, ThreadId, ThreadWords } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { namingThreads } from "./late-loading.ts";
import { SqlClient, type SqlError } from "../platform/unstable.ts";

/**
 * Whose words entered each thread, and which turns a release that keeps that started: one that
 * doesn't leaves `words_kept` empty, so what it took in is nobody known's. One that keeps them
 * without `writers` and `untold` wrote 1 there, and this one writes `WORDS_KEPT`. A record says when
 * the last such older turn began (`olderAt`): after a later one, those two no longer hold.
 */
export const threadWords = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE thread_words (thread_id TEXT PRIMARY KEY, words TEXT NOT NULL)`;
  yield* sql`ALTER TABLE turns ADD COLUMN words_kept INTEGER`;
  yield* sql`ALTER TABLE closed_turns ADD COLUMN words_kept INTEGER`;
});

/** What a turn started by a release that keeps `ThreadWords` whole has at the least as its `words_kept`. */
export const WORDS_KEPT = 2;
/** The same for one that keeps `Besides` too. This one writes it. */
export const BESIDES_KEPT = 3;

/** Words that come into a thread. */
export interface WordsAdded {
  /** The signed-in people whose they are; `undefined` is nobody known. */
  readonly people?: ReadonlyArray<string | undefined>;
  /** Whose they are where they came from GitHub, a chat or an event; `undefined` is nobody known. */
  readonly outside?: ReadonlyArray<string | undefined>;
  /** Threads they come from: everyone whose words those hold by now counts. */
  readonly threads?: ReadonlyArray<ThreadId>;
  /** Threads whose own agent said them (`WordsFields.ownWords`): the same, but for `Besides`. */
  readonly own?: ReadonlyArray<OwnWords>;
}

const Besides = Schema.Struct({
  lead: Schema.String,
  writers: Schema.Array(Schema.String),
  untold: Schema.Boolean,
});
interface Kept extends ThreadWords {
  readonly besides?: typeof Besides.Type | undefined;
}

const Stored = Schema.fromJsonString(
  Schema.Struct({
    people: Schema.Array(Schema.String),
    unknown: Schema.Boolean,
    writers: Schema.optionalKey(Schema.Array(Schema.String)),
    untold: Schema.optionalKey(Schema.Boolean),
    olderAt: Schema.optionalKey(Schema.Number),
    besides: Schema.optionalKey(Besides),
  }),
);

const UNKNOWN: ThreadWords = { people: [], unknown: true, writers: [], untold: true };

const carriesOutsideWords = (message: GramUIMessage): boolean =>
  message.parts.some((part) => part.type === "data-conversation");

/**
 * Whose words a message brings: the person's who typed it, the threads' and people's it names
 * (`wordsFrom`, `wordsBy`, `ownWords`),
 * nobody known's where it quotes others (`quotesOthers`), and otherwise nobody known's either. One
 * from a conversation outside counts as that too, since several people may write there as one.
 * Nobody known's are `outside` words only where the message says so (`fromOutside`).
 */
export const wordsOfMessage = (message: GramUIMessage): WordsAdded | undefined => {
  if (message.role !== "user") return undefined;
  const { author, sentBy, ownWords, wordsBy, wordsFrom, quotesOthers, fromOutside } =
    message.metadata ?? {};
  if (carriesOutsideWords(message)) return { outside: [undefined] };
  const nobodys: WordsAdded =
    fromOutside === true ? { outside: [undefined] } : { people: [undefined] };
  const quoted = quotesOthers === true ? nobodys : {};
  if (author === "user")
    return { ...quoted, people: [sentBy, ...(quoted.people ?? [])], threads: wordsFrom ?? [] };
  const by = (wordsBy ?? []).map((person) => person ?? undefined);
  return wordsFrom === undefined
    ? nobodys
    : {
        ...quoted,
        people: [...by, ...(quoted.people ?? [])],
        threads: wordsFrom,
        ...(ownWords === undefined ? {} : { own: ownWords }),
      };
};

/** The signed-in person whose words alone a message is, where that can be told. */
export const onlyWriterOf = (message: GramUIMessage | undefined): string | undefined => {
  const words = message === undefined ? undefined : wordsOfMessage(message);
  const [person, ...more] = words?.people ?? [];
  return more.length > 0 || words?.outside !== undefined || (words?.threads ?? []).length > 0
    ? undefined
    : person;
};

/**
 * Whether another signed-in person than `person` wrote in there, or may have. Text from GitHub, a
 * chat or an event is nobody's who wrote in the thread.
 */
export const othersWrote = ({ writers, untold }: ThreadWords, person: string): boolean =>
  untold || anotherPersonWrote({ writers }, person);

/** Whether it is known that another signed-in person did: `othersWrote`, but for what can't be told. */
export const anotherPersonWrote = (
  { writers }: Pick<ThreadWords, "writers">,
  person: string,
): boolean => writers.some((each) => each !== person);

type Written = Pick<ThreadWords, "writers" | "untold">;
const growing = (from: Written) => {
  const writers = new Set(from.writers);
  let untold = from.untold;
  return {
    writers,
    get untold() {
      return untold;
    },
    get grew() {
      return writers.size > from.writers.length || untold !== from.untold;
    },
    wrote: (person: string | undefined) => {
      if (person === undefined) untold = true;
      else writers.add(person);
    },
    holds: (theirs: Written) => {
      untold ||= theirs.untold;
      for (const person of theirs.writers) writers.add(person);
    },
  };
};

/**
 * The rows of `thread_words`, inside the caller's transaction. A record only grows.
 *
 * A worker's also says what came in from anywhere but the agent of `lead`, the orchestrator that
 * started it (`besides`). Only Gram making the worker begins that. Without it, as in a thread from
 * before this, an adopted, a moved or a forked one, everything counts against everyone. What a thread
 * itself holds is told apart in it already, so its own words add nothing there.
 */
export const makeThreadWordRows = (sql: SqlClient.SqlClient) => {
  const olderTurnAt = (threadId: string) =>
    Effect.map(
      sql<{ at: number }>`SELECT COALESCE(MAX(started_at), 0) AS at FROM (
        SELECT started_at FROM turns
          WHERE thread_id = ${threadId} AND words_kept < ${WORDS_KEPT}
        UNION ALL SELECT started_at FROM closed_turns
          WHERE thread_id = ${threadId} AND words_kept < ${WORDS_KEPT})`,
      ([row]) => Number(row?.at ?? 0),
    );

  const readKept = (threadId: string): Effect.Effect<Kept, SqlError> =>
    Effect.gen(function* () {
      const [row] = yield* sql<{ words: string; missed: number; older: number }>`SELECT words,
          EXISTS (SELECT 1 FROM turns
              WHERE thread_id = ${threadId} AND COALESCE(words_kept, 0) < ${BESIDES_KEPT})
            OR EXISTS (SELECT 1 FROM closed_turns
              WHERE thread_id = ${threadId} AND COALESCE(words_kept, 0) < ${BESIDES_KEPT}) AS older,
          EXISTS (SELECT 1 FROM turns WHERE thread_id = ${threadId} AND words_kept IS NULL)
            OR EXISTS (SELECT 1 FROM closed_turns
              WHERE thread_id = ${threadId} AND words_kept IS NULL) AS missed
        FROM thread_words WHERE thread_id = ${threadId}`;
      if (row === undefined) return UNKNOWN;
      const stored = Schema.decodeUnknownOption(Stored)(row.words);
      if (stored._tag === "None") return UNKNOWN;
      const { people, unknown, olderAt = 0 } = stored.value;
      const whole = (yield* olderTurnAt(threadId)) <= olderAt;
      const { writers = people, untold = unknown } = whole ? stored.value : {};
      const besides = Number(row.older) === 0 ? stored.value.besides : undefined;
      return Number(row.missed) === 0
        ? { people, unknown, writers, untold, besides }
        : { people, unknown: true, writers, untold: true };
    });

  const read = (threadId: string, reader?: string): Effect.Effect<ThreadWords, SqlError> =>
    Effect.map(readKept(threadId), ({ besides, ...words }) =>
      besides === undefined || besides.lead !== reader
        ? words
        : { ...words, writers: besides.writers, untold: besides.untold },
    );

  const write = (threadId: string, words: Kept) =>
    Effect.gen(function* () {
      const kept = JSON.stringify({ ...words, olderAt: yield* olderTurnAt(threadId) });
      yield* sql`INSERT INTO thread_words (thread_id, words) VALUES (${threadId}, ${kept})
        ON CONFLICT (thread_id) DO UPDATE SET words = excluded.words`;
    });

  return {
    /** For the turn of `reader` where given: without what its own agent sent this worker of its. */
    read,
    /**
     * A new thread holds nobody's words, and nobody known's when it carries on an agent session from
     * before it. One seen before, closed here or moved here, is not new. One that runs on another
     * server, as its record there isn't read, has no `besides`.
     */
    begin: (thread: Thread): Effect.Effect<void, SqlError> => {
      const { agentSessionId, id: threadId, sentTo, spawnedBy } = thread;
      const resumes = agentSessionId !== undefined;
      const besides = { lead: spawnedBy?.threadId, writers: [], untold: false };
      const apart = spawnedBy !== undefined && sentTo === undefined && !resumes;
      const words = { people: [], unknown: resumes, writers: [], untold: resumes };
      return sql`INSERT INTO thread_words (thread_id, words)
        SELECT ${threadId}, ${JSON.stringify(apart ? { ...words, besides } : words)}
        WHERE NOT EXISTS (SELECT 1 FROM closed_threads WHERE thread_id = ${threadId})
          AND NOT EXISTS (SELECT 1 FROM closed_messages WHERE thread_id = ${threadId})
          AND NOT EXISTS (SELECT 1 FROM messages WHERE thread_id = ${threadId})
        ON CONFLICT (thread_id) DO NOTHING`.pipe(Effect.asVoid, namingThreads);
    },
    /** Where its orchestrator is another now, or none, everything counts from here on, for good. */
    changes: (before: Thread, after: Thread): Effect.Effect<void, SqlError> =>
      before.spawnedBy?.threadId === after.spawnedBy?.threadId
        ? Effect.void
        : sql`UPDATE thread_words SET words = json_remove(words, '$.besides')
            WHERE thread_id = ${after.id} AND json_valid(words)`.pipe(Effect.asVoid),
    /** For a thread deleted for good. A live one keeps its record, and one without any is unknown. */
    forget: (threadId: string): Effect.Effect<void, SqlError> =>
      sql`DELETE FROM thread_words WHERE thread_id = ${threadId}
        AND thread_id NOT IN (SELECT id FROM threads)`.pipe(Effect.asVoid),
    add: (threadId: string, added: WordsAdded): Effect.Effect<void, SqlError> =>
      Effect.gen(function* () {
        const { besides, ...before } = yield* readKept(threadId);
        const all = growing(before);
        const others = besides === undefined ? undefined : growing(besides);
        for (const person of added.people ?? []) {
          all.wrote(person);
          others?.wrote(person);
        }
        const people = new Set(before.people);
        for (const person of all.writers) people.add(person);
        let unknown = before.unknown || all.untold;
        for (const person of added.outside ?? [])
          if (person === undefined) unknown = true;
          else people.add(person);
        const takes = (theirs: ThreadWords, besidesToo: boolean) => {
          all.holds(theirs);
          if (besidesToo) others?.holds(theirs);
          unknown ||= theirs.unknown;
          for (const person of theirs.people) people.add(person);
        };
        for (const from of added.threads ?? []) takes(yield* read(from), from !== threadId);
        for (const { held, of } of added.own ?? [])
          takes(held ?? (yield* read(of)), of !== threadId && of !== besides?.lead);
        if (
          people.size === before.people.length &&
          unknown === before.unknown &&
          !all.grew &&
          others?.grew !== true
        )
          return;
        yield* write(threadId, {
          people: [...people],
          unknown,
          writers: [...all.writers],
          untold: all.untold,
          ...(besides === undefined || others === undefined
            ? {}
            : {
                besides: {
                  lead: besides.lead,
                  writers: [...others.writers],
                  untold: others.untold,
                },
              }),
        });
      }),
  };
};

/** What `ThreadStore` has of these. */
export interface ThreadWordsStore {
  /**
   * Whose words ever entered the thread. A thread from before this was kept, one that had a turn
   * under a release that doesn't keep it, and a record that can't be read count as `unknown`.
   *
   * For the turn of `reader`, where that is the orchestrator that started this worker: `writers` and
   * `untold` without what its own agent sent the worker, which it has already.
   */
  threadWords(threadId: ThreadId, reader?: ThreadId): Effect.Effect<ThreadWords>;
  /**
   * Records words before the agent can read them. `upsertMessage` does it for a message's own. A
   * record only grows, whatever a rewind or an undo removes.
   */
  addThreadWords(threadId: ThreadId, added: WordsAdded | undefined): Effect.Effect<void>;
}

export const makeThreadWordsStore = (
  sql: SqlClient.SqlClient,
  rows: ReturnType<typeof makeThreadWordRows>,
): ThreadWordsStore => ({
  threadWords: (threadId, reader) => Effect.orDie(rows.read(threadId, reader)),
  addThreadWords: (threadId, added) =>
    added === undefined
      ? Effect.void
      : sql.withTransaction(rows.add(threadId, added)).pipe(Effect.orDie),
});
