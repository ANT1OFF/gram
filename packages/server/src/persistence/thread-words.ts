import type { GramUIMessage, ThreadId, ThreadWords } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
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

/** What a turn started by a release that keeps `ThreadWords` whole has as its `words_kept`. */
export const WORDS_KEPT = 2;

/** Words that come into a thread. */
export interface WordsAdded {
  /** The signed-in people whose they are; `undefined` is nobody known. */
  readonly people?: ReadonlyArray<string | undefined>;
  /** Whose they are where they came from GitHub, a chat or an event; `undefined` is nobody known. */
  readonly outside?: ReadonlyArray<string | undefined>;
  /** Threads they come from: everyone whose words those hold by now counts. */
  readonly threads?: ReadonlyArray<ThreadId>;
}

const Stored = Schema.fromJsonString(
  Schema.Struct({
    people: Schema.Array(Schema.String),
    unknown: Schema.Boolean,
    writers: Schema.optionalKey(Schema.Array(Schema.String)),
    untold: Schema.optionalKey(Schema.Boolean),
    olderAt: Schema.optionalKey(Schema.Number),
  }),
);

const UNKNOWN: ThreadWords = { people: [], unknown: true, writers: [], untold: true };

const carriesOutsideWords = (message: GramUIMessage): boolean =>
  message.parts.some((part) => part.type === "data-conversation");

/**
 * Whose words a message brings: the person's who typed it, the threads' it names (`wordsFrom`),
 * nobody known's where it quotes others (`quotesOthers`), and otherwise nobody known's either. One
 * from a conversation outside counts as that too, since several people may write there as one.
 * Nobody known's are `outside` words only where the message says so (`fromOutside`).
 */
export const wordsOfMessage = (message: GramUIMessage): WordsAdded | undefined => {
  if (message.role !== "user") return undefined;
  const { author, sentBy, wordsFrom, quotesOthers, fromOutside } = message.metadata ?? {};
  if (carriesOutsideWords(message)) return { outside: [undefined] };
  const nobodys: WordsAdded =
    fromOutside === true ? { outside: [undefined] } : { people: [undefined] };
  const quoted = quotesOthers === true ? nobodys : {};
  if (author === "user")
    return { ...quoted, people: [sentBy, ...(quoted.people ?? [])], threads: wordsFrom ?? [] };
  return wordsFrom === undefined ? nobodys : { people: [], ...quoted, threads: wordsFrom };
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

/** The rows of `thread_words`, inside the caller's transaction. A record only grows. */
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

  const read = (threadId: string): Effect.Effect<ThreadWords, SqlError> =>
    Effect.gen(function* () {
      const [row] = yield* sql<{ words: string; missed: number }>`SELECT words,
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
      return Number(row.missed) === 0
        ? { people, unknown, writers, untold }
        : { people, unknown: true, writers, untold: true };
    });

  const write = (threadId: string, words: ThreadWords) =>
    Effect.gen(function* () {
      const kept = JSON.stringify({ ...words, olderAt: yield* olderTurnAt(threadId) });
      yield* sql`INSERT INTO thread_words (thread_id, words) VALUES (${threadId}, ${kept})
        ON CONFLICT (thread_id) DO UPDATE SET words = excluded.words`;
    });

  return {
    read,
    /**
     * A new thread holds nobody's words, and nobody known's when it carries on an agent session from
     * before it (`resumes`). One seen before, closed here or moved here, is not new.
     */
    begin: (threadId: string, resumes: boolean): Effect.Effect<void, SqlError> =>
      sql`INSERT INTO thread_words (thread_id, words)
        SELECT ${threadId}, ${JSON.stringify({ people: [], unknown: resumes, writers: [], untold: resumes })}
        WHERE NOT EXISTS (SELECT 1 FROM closed_threads WHERE thread_id = ${threadId})
          AND NOT EXISTS (SELECT 1 FROM closed_messages WHERE thread_id = ${threadId})
          AND NOT EXISTS (SELECT 1 FROM messages WHERE thread_id = ${threadId})
        ON CONFLICT (thread_id) DO NOTHING`.pipe(Effect.asVoid),
    /** For a thread deleted for good. A live one keeps its record, and one without any is unknown. */
    forget: (threadId: string): Effect.Effect<void, SqlError> =>
      sql`DELETE FROM thread_words WHERE thread_id = ${threadId}
        AND thread_id NOT IN (SELECT id FROM threads)`.pipe(Effect.asVoid),
    add: (threadId: string, added: WordsAdded): Effect.Effect<void, SqlError> =>
      Effect.gen(function* () {
        const before = yield* read(threadId);
        const people = new Set(before.people);
        const writers = new Set(before.writers);
        let { unknown, untold } = before;
        for (const person of added.people ?? [])
          if (person === undefined) unknown = untold = true;
          else {
            people.add(person);
            writers.add(person);
          }
        for (const person of added.outside ?? [])
          if (person === undefined) unknown = true;
          else people.add(person);
        for (const from of added.threads ?? []) {
          const theirs = yield* read(from);
          unknown ||= theirs.unknown;
          untold ||= theirs.untold;
          for (const person of theirs.people) people.add(person);
          for (const person of theirs.writers) writers.add(person);
        }
        if (
          people.size === before.people.length &&
          writers.size === before.writers.length &&
          unknown === before.unknown &&
          untold === before.untold
        )
          return;
        yield* write(threadId, { people: [...people], unknown, writers: [...writers], untold });
      }),
  };
};
