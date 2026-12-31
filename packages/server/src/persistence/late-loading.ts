import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SqlClient, SqlError } from "../platform/unstable.ts";
import type { LateMessages, LateThread } from "./late-messages.ts";
import type { ThreadStoreShape } from "./store-port.ts";

const NamingThreads = Context.Reference<boolean>("@gram/server/NamingThreads", {
  defaultValue: () => false,
});

export const isNamingThreads = (context: Context.Context<never>): boolean =>
  Context.get(context, NamingThreads);

/**
 * For an effect whose every statement on messages has the ids of the threads it is about among its
 * parameters, or means only messages that an earlier one of its own did.
 */
export const namingThreads = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, NamingThreads, true);

/** On a client whose database was made without its messages. */
export const lateMessages = Symbol("messages still to be loaded");

export interface LateClient {
  readonly [lateMessages]: {
    readonly messages: LateMessages;
    /**
     * Loads threads a group at a time, letting others write in between (`sharedLoads`). Not in a
     * transaction.
     */
    readonly load: (ids: ReadonlyArray<string>) => Effect.Effect<void, SqlError>;
    /** Waits until no transaction is under way. Not in one. */
    readonly settled: Effect.Effect<void>;
  };
}

const isLate = (sql: object): sql is LateClient => lateMessages in sql;

const lateOf = (sql: SqlClient.SqlClient): LateClient[typeof lateMessages] | undefined => {
  const late = isLate(sql) ? sql[lateMessages] : undefined;
  return late === undefined || late.messages.done ? undefined : late;
};

/** The threads whose messages `sql` has yet to load, or has loaded in a transaction under way. */
export const threadsStillLate = (sql: SqlClient.SqlClient): ReadonlyArray<LateThread> => {
  const messages = lateOf(sql)?.messages;
  return messages === undefined ? [] : [...messages.waiting, ...messages.uncommitted];
};

const isInTransaction = (sql: SqlClient.SqlClient) =>
  Effect.serviceOption(sql.transactionService).pipe(Effect.map(Option.isSome));

const loadUntilSettled = (
  late: LateClient[typeof lateMessages],
  values: ReadonlyArray<unknown>,
): Effect.Effect<void, SqlError> =>
  Effect.suspend(() => {
    const waiting = late.messages.among(values);
    if (waiting.length > 0)
      return Effect.andThen(late.load(waiting), loadUntilSettled(late, values));
    return late.messages.isUncommitted(values)
      ? Effect.andThen(late.settled, loadUntilSettled(late, values))
      : Effect.void;
  });

/**
 * Loads the threads among `values` before anybody waits for the writer. What a transaction under way
 * has loaded may yet be undone, so that is waited for and looked at again. In a transaction it
 * leaves loading to the writer itself.
 */
export const loadThreads = (
  sql: SqlClient.SqlClient,
  values: ReadonlyArray<unknown>,
): Effect.Effect<void, SqlError> =>
  Effect.suspend(() => {
    const late = lateOf(sql);
    if (late === undefined) return Effect.void;
    return Effect.flatMap(isInTransaction(sql), (within) =>
      within ? Effect.void : loadUntilSettled(late, values),
    );
  });

/**
 * Loads what a read beside the writer needs; `false` when that read can't see it, and the writer is
 * to be asked instead, which waits for a transaction under way.
 */
export const loadedFor = (
  sql: SqlClient.SqlClient,
  statement: string,
  params: ReadonlyArray<unknown>,
): Effect.Effect<boolean, SqlError> =>
  Effect.withFiber((fiber) => {
    const late = lateOf(sql);
    if (late === undefined) return Effect.succeed(true);
    const { messages } = late;
    const needed = () => messages.neededBy(statement, params, isNamingThreads(fiber.context));
    const isAllThere = Effect.sync(() => needed().length === 0 && !messages.mayMiss(statement));
    return Effect.flatMap(isInTransaction(sql), (within) =>
      within
        ? isAllThere
        : Effect.suspend(() => (messages.mayMiss(statement) ? late.settled : Effect.void)).pipe(
            Effect.andThen(Effect.suspend(() => late.load(needed()))),
            Effect.andThen(isAllThere),
          ),
    );
  });

const NAMING_THREADS = [
  "appendToMessage",
  "closeThread",
  "copyMessages",
  "deleteMessage",
  "eraseClosed",
  "exportHistory",
  "firstMessages",
  "getMessage",
  "getMessageTurn",
  "hasMessages",
  "lastMessages",
  "lastSender",
  "listClosedMessages",
  "listMessages",
  "listMessagesFrom",
  "messageCount",
  "messageMarks",
  "messageTextsAfter",
  "messagesSince",
  "messagesWith",
  "messagesWithParts",
  "movedThreadConflict",
  "openMessage",
  "previousMessage",
  "recentMessages",
  "refreshSearch",
  "rememberClosed",
  "removeThread",
  "restoreClosedHistory",
  "returnMovedThread",
  "rewindThread",
  "settleMessage",
  "stageMovedThread",
  "stageMovedWorkspace",
  "stampMessage",
  "storedMessages",
  "truncateMessagesAfter",
  "truncateMessagesFrom",
  "turnMessages",
  "upsertMessage",
  "userMessagePage",
] as const satisfies ReadonlyArray<keyof ThreadStoreShape>;

/** `store` with the threads each of its operations names loaded before it asks for the writer. */
export const loadingThreads = (
  sql: SqlClient.SqlClient,
  store: ThreadStoreShape,
): ThreadStoreShape => {
  const wrapped = Object.fromEntries(
    NAMING_THREADS.map((name) => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each is called with its own arguments, and its answer passed on
      const operation = store[name] as (
        ...args: ReadonlyArray<unknown>
      ) => Effect.Effect<unknown, unknown, unknown>;
      return [
        name,
        (...args: ReadonlyArray<unknown>) =>
          loadThreads(sql, args).pipe(
            Effect.orDie,
            Effect.andThen(operation(...args)),
            namingThreads,
          ),
      ];
    }),
  );
  return { ...store, ...wrapped };
};
