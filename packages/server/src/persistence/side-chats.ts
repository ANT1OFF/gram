import { AgentKind, CodexHome, SideChatMessage, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SqlClient, type SqlError } from "../platform/unstable.ts";
import { decodeStored } from "./stored.ts";

/** One side chat a thread, as JSON: it is read and written whole, and goes with its thread. */
export const sideChats = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE side_chats (thread_id TEXT PRIMARY KEY, data TEXT NOT NULL)`;
});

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
});
