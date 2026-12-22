import {
  AgentKind,
  CodexHome,
  SideChatMessage,
  type ThreadId,
  type UsageSummary,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SqlClient, type SqlError } from "../platform/unstable.ts";
import { decodeStored } from "./stored.ts";

/** One side chat a thread, as JSON: it is read and written whole, and goes with its thread. */
export const sideChats = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE side_chats (thread_id TEXT PRIMARY KEY, data TEXT NOT NULL)`;
});

/**
 * What each side chat answer used, for the usage overview: numbers and the ids that find it in the
 * agent's own history, none of its text. It outlives a cleared side chat, and goes with its thread.
 */
export const sideAnswers = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE side_answers (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    reason TEXT NOT NULL,
    usage TEXT,
    agent TEXT NOT NULL,
    model TEXT,
    model_conflict INTEGER NOT NULL,
    source_session TEXT,
    native_ids TEXT
  )`;
  yield* sql`CREATE INDEX side_answers_thread ON side_answers(thread_id)`;
  yield* sql`CREATE INDEX side_answers_started ON side_answers(started_at)`;
});

/** One answer's use. */
export interface SideAnswerUse {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly reason: "completed" | "interrupted" | "error";
  /** Absent when the agent reported none. */
  readonly usage?: UsageSummary | undefined;
  readonly agent: AgentKind;
  /** Absent when the answer named none, or more than one (`modelConflict`). */
  readonly model?: string | undefined;
  readonly modelConflict: boolean;
  readonly sourceSession?: string | undefined;
  readonly nativeIds?: ReadonlyArray<string> | undefined;
}

/** What a thread keeps of its side chat across restarts. */
export const StoredSideChat = Schema.Struct({
  messages: Schema.Array(SideChatMessage),
  /** The agent session that answers, to resume where the thread still runs as it did then. */
  session: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      agent: AgentKind,
      codexHome: Schema.optionalKey(CodexHome),
      /** The machine, folder and login it ran with (`placeOf`): it resumes nowhere else. */
      place: Schema.String,
    }),
  ),
  /** The last finished message of the thread the session knows. */
  seen: Schema.optionalKey(Schema.String),
});
export type StoredSideChat = typeof StoredSideChat.Type;

/** The side chats' part of `ThreadStore`. */
export interface SideChatStore {
  /** The thread's side chat, or `undefined` when it has none, or one that no longer decodes. */
  sideChat(threadId: ThreadId): Effect.Effect<StoredSideChat | undefined>;
  /** Keeps it while the thread exists; `undefined` forgets it. */
  saveSideChat(threadId: ThreadId, chat: StoredSideChat | undefined): Effect.Effect<void>;
  /** Records what an answer used, while its thread is open or closed. */
  bookSideAnswer(use: SideAnswerUse): Effect.Effect<void>;
}

export const sideChatStore = (
  sql: SqlClient.SqlClient,
  run: <A>(effect: Effect.Effect<A, SqlError>) => Effect.Effect<A>,
): SideChatStore => ({
  sideChat: (threadId) =>
    run(
      sql<{ data: string }>`SELECT data FROM side_chats WHERE thread_id = ${threadId}`.pipe(
        Effect.map(([row]) => {
          if (row === undefined) return undefined;
          const decoded = decodeStored(StoredSideChat, row.data);
          return decoded.ok ? decoded.value : undefined;
        }),
      ),
    ),
  saveSideChat: (threadId, chat) =>
    run(
      (chat === undefined
        ? sql`DELETE FROM side_chats WHERE thread_id = ${threadId}`
        : sql`INSERT INTO side_chats (thread_id, data)
            SELECT id, ${JSON.stringify(chat)} FROM threads WHERE id = ${threadId}
            ON CONFLICT (thread_id) DO UPDATE SET data = excluded.data`
      ).pipe(Effect.asVoid),
    ),
  bookSideAnswer: (use) =>
    run(
      sql`INSERT OR IGNORE INTO side_answers
          (id, thread_id, started_at, ended_at, reason, usage, agent, model, model_conflict,
            source_session, native_ids)
        SELECT ${use.id}, ${use.threadId}, ${use.startedAt}, ${use.endedAt}, ${use.reason},
          ${use.usage === undefined ? null : JSON.stringify(use.usage)}, ${use.agent},
          ${use.model ?? null}, ${use.modelConflict ? 1 : 0}, ${use.sourceSession ?? null},
          ${use.nativeIds === undefined ? null : JSON.stringify(use.nativeIds)}
        WHERE EXISTS (SELECT 1 FROM threads WHERE id = ${use.threadId})
          OR EXISTS (SELECT 1 FROM closed_threads WHERE thread_id = ${use.threadId})`.pipe(
        Effect.asVoid,
      ),
    ),
});
