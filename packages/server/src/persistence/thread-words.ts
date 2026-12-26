import type { GramUIMessage, ThreadId, ThreadWords } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SqlClient, type SqlError } from "../platform/unstable.ts";

/**
 * Whose words entered each thread, and which turns a release that keeps that started: one that
 * doesn't leaves `words_kept` empty, so what it took in is nobody known's.
 */
export const threadWords = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE thread_words (thread_id TEXT PRIMARY KEY, words TEXT NOT NULL)`;
  yield* sql`ALTER TABLE turns ADD COLUMN words_kept INTEGER`;
  yield* sql`ALTER TABLE closed_turns ADD COLUMN words_kept INTEGER`;
});

/** Words that come into a thread. */
export interface WordsAdded {
  /** The signed-in people whose they are; `undefined` is nobody known. */
  readonly people?: ReadonlyArray<string | undefined>;
  /** Threads they come from: everyone whose words those hold by now counts. */
  readonly threads?: ReadonlyArray<ThreadId>;
}

const Stored = Schema.fromJsonString(
  Schema.Struct({ people: Schema.Array(Schema.String), unknown: Schema.Boolean }),
);

const UNKNOWN: ThreadWords = { people: [], unknown: true };

const carriesOutsideWords = (message: GramUIMessage): boolean =>
  message.parts.some((part) => part.type === "data-conversation");

/**
 * Whose words a message brings: the person's who typed it, the threads' it names (`wordsFrom`),
 * nobody known's where it quotes others (`quotesOthers`), and otherwise nobody known's either. One from a conversation outside counts as that too, since several
 * people may write there as one.
 */
export const wordsOfMessage = (message: GramUIMessage): WordsAdded | undefined => {
  if (message.role !== "user") return undefined;
  const { author, sentBy, wordsFrom, quotesOthers } = message.metadata ?? {};
  if (carriesOutsideWords(message)) return { people: [undefined] };
  const quoted = quotesOthers === true ? [undefined] : [];
  if (author === "user") return { people: [sentBy, ...quoted], threads: wordsFrom ?? [] };
  return wordsFrom === undefined ? { people: [undefined] } : { people: quoted, threads: wordsFrom };
};

/** Whether anyone's words but `person`'s are in there, or may be. */
export const othersIn = ({ people, unknown }: ThreadWords, person: string): boolean =>
  unknown || people.some((each) => each !== person);

/** The rows of `thread_words`, inside the caller's transaction. A record only grows. */
export const makeThreadWordRows = (sql: SqlClient.SqlClient) => {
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
      return Number(row.missed) === 0 ? stored.value : { ...stored.value, unknown: true };
    });

  const write = (threadId: string, words: ThreadWords) =>
    sql`INSERT INTO thread_words (thread_id, words) VALUES (${threadId}, ${JSON.stringify(words)})
      ON CONFLICT (thread_id) DO UPDATE SET words = excluded.words`;

  return {
    read,
    /**
     * A new thread holds nobody's words, and nobody known's when it carries on an agent session from
     * before it (`resumes`). One seen before, closed here or moved here, is not new.
     */
    begin: (threadId: string, resumes: boolean): Effect.Effect<void, SqlError> =>
      sql`INSERT INTO thread_words (thread_id, words)
        SELECT ${threadId}, ${JSON.stringify({ people: [], unknown: resumes })}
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
        let { unknown } = before;
        for (const person of added.people ?? [])
          if (person === undefined) unknown = true;
          else people.add(person);
        for (const from of added.threads ?? []) {
          const theirs = yield* read(from);
          unknown ||= theirs.unknown;
          for (const person of theirs.people) people.add(person);
        }
        if (people.size === before.people.length && unknown === before.unknown) return;
        yield* write(threadId, { people: [...people], unknown });
      }),
  };
};
