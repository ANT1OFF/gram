import type { GramUIMessage, ThreadId, UserInput } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { findUserMessages, type ThreadStoreShape } from "../persistence/thread-store.ts";
import {
  anotherPersonWrote,
  type WordsAdded,
  wordsOfMessage,
} from "../persistence/thread-words.ts";
import { TurnAnswers } from "../runtime/turn-answers.ts";
import { userParts } from "../runtime/user-input.ts";

/** Whether a person typed it into the thread, rather than a conversation outside. */
export const isTyped = (message: GramUIMessage): boolean =>
  message.metadata?.author === "user" &&
  !message.parts.some((part) => part.type === "data-conversation");

/** Who typed it, where a person did and is known. */
export const typedBy = (message: GramUIMessage): string | undefined =>
  message.metadata?.author === "user" ? message.metadata.sentBy : undefined;

/** Everyone who typed or answered in the turn a thread was in at `at`; undefined for one nobody knows. */
export const wroteInTurnAt = (
  store: Pick<ThreadStoreShape, "turnMessages" | "userMessagePage">,
  threadId: ThreadId,
  at: number,
): Effect.Effect<ReadonlyArray<string | undefined>> => {
  const before = (message: GramUIMessage) => (message.metadata?.createdAt ?? 0) <= at;
  return Effect.gen(function* () {
    const [newest] = yield* findUserMessages(store, threadId, {
      from: "newest",
      count: 1,
      keep: before,
    });
    const turnId = newest?.metadata?.turnId;
    if (turnId === undefined) return newest === undefined ? [] : [undefined];
    const messages = yield* store.turnMessages(threadId, turnId);
    return [
      ...messages.filter((message) => isTyped(message) && before(message)).map(typedBy),
      ...(yield* TurnAnswers).of(turnId),
    ];
  });
};

/**
 * Who typed the thread's newest typed message, of those up to `at` where that is given.
 * Undefined where nobody typed one, or nobody is known to have.
 */
export const lastTypedBy = (
  store: Pick<ThreadStoreShape, "userMessagePage">,
  threadId: ThreadId,
  at = Infinity,
): Effect.Effect<string | undefined> =>
  findUserMessages(store, threadId, {
    from: "newest",
    count: 1,
    keep: (message) => isTyped(message) && (message.metadata?.createdAt ?? 0) <= at,
  }).pipe(Effect.map(([newest]) => (newest === undefined ? undefined : typedBy(newest))));

const typed = (parts: GramUIMessage["parts"]) =>
  JSON.stringify(parts.filter(({ type }) => type === "text" || type === "file"));

/** What a person typed and attached, as the message made of it will hold it. */
export const typedParts = (input: UserInput): string => typed(userParts(input, ""));

/** Whether a message still says what it was sent with (`typedParts`), so nobody edited it since. */
export const sameTyped = (message: GramUIMessage, sent: string): boolean =>
  typed(message.parts) === sent;

/** Another person's words, or words nobody can be told to have written. */
export type Others = "another" | "untold";

/**
 * Whether anything but typed messages brings a turn the words of another person than `person`, or of
 * nobody known. Text known to come from outside, a wake and a report of what `person` alone wrote in
 * don't. `reader` is the thread the turn is in: what its own agent once said or set doesn't either.
 */
export const othersIn = (
  store: Pick<ThreadStoreShape, "threadWords">,
  inputs: ReadonlyArray<GramUIMessage>,
  person: string,
  reader: ThreadId,
): Effect.Effect<Others | undefined> =>
  Effect.gen(function* () {
    let found: Others | undefined;
    for (const message of inputs) {
      if (isTyped(message)) continue;
      const others = yield* othersAmong(store, wordsOfMessage(message) ?? {}, person, reader);
      if (others === "another") return others;
      found = others ?? found;
    }
    return found;
  });

/** Whether another person than `person`, or nobody known, is among whose words `reader` is told. */
export const othersAmong = (
  store: Pick<ThreadStoreShape, "threadWords">,
  { people = [], threads = [], own = [] }: WordsAdded,
  person: string,
  reader: ThreadId,
): Effect.Effect<Others | undefined> =>
  Effect.gen(function* () {
    if (people.some((each) => each !== undefined && each !== person)) return "another";
    let found: Others | undefined = people.includes(undefined) ? "untold" : undefined;
    const elsewhere = own.flatMap(({ of }) => (of === reader ? [] : [of]));
    for (const thread of [...threads, ...elsewhere]) {
      const words = yield* store.threadWords(thread, reader);
      if (anotherPersonWrote(words, person)) return "another";
      if (words.untold) found = "untold";
    }
    return found;
  });
