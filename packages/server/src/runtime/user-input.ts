import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import * as Option from "effect/Option";
import {
  fromOwnOrchestrator,
  fenceThreadMessage,
  type ThreadId,
  type ConversationRef,
  type SendResult,
  type TurnId,
  type SlashCommand,
  type UserInput,
  type QueuedInput,
  type GramUIMessage,
  type MessageMetadata,
  type ScreenContext,
  screenAllowed,
  screenLine,
  type CompanionSettings,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { ActingPerson } from "../embedding/person.ts";

/** A client's input with no `waitNote`, which only the server sets. */
export const typedInput = (input: UserInput): UserInput => {
  const { waitNote, ...typed } = input;
  return waitNote === undefined ? input : typed;
};

/**
 * A client's input with none of what only the server sets: who wrote it (`author`), the thread
 * that sent it (`origin`), a notice card (`notice`), the note on Waiting on you (`waitNote`), what
 * the person is in on their screen unless `screenedInput` let it through (`screen`), whose words
 * it carries (`wordsFrom`, `wordsBy`, `ownWords`), the id it was sent under (`clientMessageId`, from the call alone), and the embedding host's conversation (`conversation`) and person (`writtenBy`). Every RPC that takes a `UserInput` from a
 * client passes it through here first, so a person can't pass their words off as Gram's, another
 * thread's or an outside conversation's.
 */
export const clientInput = (input: UserInput): UserInput => {
  const {
    author: _author,
    origin: _origin,
    notice: _notice,
    waitNote: _waitNote,
    conversation: _conversation,
    writtenBy: _writtenBy,
    screen: _screen,
    wordsFrom: _wordsFrom,
    clientMessageId: _clientMessageId,
    wordsBy: _wordsBy,
    ownWords: _ownWords,
    ...typed
  } = input;
  return typed;
};

/** A companion message's client input, its `screen` as far as the person's settings allow. */
export const screenedInput = (
  input: UserInput,
  settings: { readonly companion?: CompanionSettings },
): UserInput => {
  const screen = screenAllowed(input.screen, settings);
  return { ...clientInput(input), ...(screen === undefined ? {} : { screen }) };
};

/** What of `stored` only the server sets, kept on an edit of it whatever the client sent. */
export const serverSetOf = (stored: UserInput): Partial<UserInput> => ({
  ...(stored.author === undefined ? {} : { author: stored.author }),
  ...(stored.origin === undefined ? {} : { origin: stored.origin }),
  ...(stored.notice === undefined ? {} : { notice: stored.notice }),
  ...(stored.waitNote === undefined ? {} : { waitNote: stored.waitNote }),
  ...(stored.conversation === undefined ? {} : { conversation: stored.conversation }),
  ...(stored.writtenBy === undefined ? {} : { writtenBy: stored.writtenBy }),
  ...(stored.screen === undefined ? {} : { screen: stored.screen }),
  ...(stored.wordsFrom === undefined ? {} : { wordsFrom: stored.wordsFrom }),
  ...(stored.wordsBy === undefined ? {} : { wordsBy: stored.wordsBy }),
  ...(stored.ownWords === undefined ? {} : { ownWords: stored.ownWords }),
  ...(stored.quotesOthers === true ? { quotesOthers: true } : {}),
  ...(stored.fromOutside === true ? { fromOutside: true } : {}),
  ...(stored.clientMessageId === undefined ? {} : { clientMessageId: stored.clientMessageId }),
});

/**
 * `stored`, a waiting message, as a client changed it. A client can't say then that what it holds of
 * nobody known's came from outside (`fromOutside`): only what was said as it was sent stands.
 */
export const editedInput = (input: UserInput, stored: UserInput): UserInput => {
  const { fromOutside: _outside, ...typed } = clientInput(input);
  return { ...typed, ...serverSetOf(stored) };
};

const shownScreen = (screen: ScreenContext): ScreenContext =>
  screen.hidden === true ? { app: screen.app, hidden: true } : screen;

/** A queued item put back after a send that didn't go: its turn was closed, and isn't reused. */
export const notInFlight = (item: QueuedInput): QueuedInput => {
  const { turnId: _, ...queued } = item;
  return queued;
};

/**
 * `input` given to `send` or `steer`, its `author` as the server establishes it: Gram's when it
 * carries a notice or its caller said so, the user's unless another thread sent it (`origin`).
 */
/** What `send` answers of how an input went: queued or not, and the turn it started. */
export const sendResultOf = (result: {
  readonly queued: boolean;
  readonly turnId?: TurnId | undefined;
}): SendResult =>
  result.turnId === undefined
    ? { queued: result.queued }
    : { queued: result.queued, turnId: result.turnId };

export const authored = (input: UserInput): UserInput => {
  const { author, ...rest } = input;
  if (author === "server" || input.notice !== undefined) return { ...rest, author: "server" };
  return input.origin === undefined ? { ...rest, author: "user" } : rest;
};

/**
 * What the user typed of `input`, without the note on Waiting on you the server added to it, even
 * where an edit of the queued message left it other than at the end.
 */
export const typedText = (input: UserInput) => {
  const note = input.waitNote;
  if (note === undefined) return input.text;
  const at = input.text.lastIndexOf(note);
  if (at === -1) return input.text;
  const before = input.text.slice(0, at);
  return (
    (before.endsWith("\n\n") ? before.slice(0, -2) : before) + input.text.slice(at + note.length)
  );
};

/**
 * A user message's parts: its text, attached files, the notice or origin the transcript shows, and
 * what Gram told the agent with it.
 */
export const userParts = (input: UserInput, messageId: string): GramUIMessage["parts"] => [
  { type: "text", text: typedText(input) },
  ...(input.attachments ?? []).map((attachment) => ({
    type: "file" as const,
    mediaType: attachment.mediaType ?? "application/octet-stream",
    filename: attachment.name ?? basename(attachment.path),
    url: pathToFileURL(attachment.path).href,
  })),
  ...(input.notice === undefined
    ? []
    : [
        input.notice.kind === "orchestration"
          ? { type: "data-orchestration-digest" as const, id: messageId, data: input.notice }
          : input.notice.kind === "idleCompact"
            ? { type: "data-idle-compact" as const, id: messageId, data: input.notice }
            : input.notice.kind === "humanReview"
              ? { type: "data-human-review-notice" as const, id: messageId, data: input.notice }
              : { type: "data-review-notice" as const, id: messageId, data: input.notice },
      ]),
  ...(input.origin === undefined
    ? []
    : [{ type: "data-thread-origin" as const, id: messageId, data: input.origin }]),
  ...(input.conversation === undefined
    ? []
    : [{ type: "data-conversation" as const, id: messageId, data: input.conversation }]),
  ...(input.waitNote === undefined
    ? []
    : [{ type: "data-wait-note" as const, id: messageId, data: { text: input.waitNote } }]),
  ...(input.screen === undefined
    ? []
    : [{ type: "data-screen" as const, id: messageId, data: shownScreen(input.screen) }]),
];

/** Input in Gram's own words, which carries nobody else's. */
export const gramSays = (text: string): UserInput => ({ text, author: "server", wordsFrom: [] });

/**
 * What a message's metadata says of who wrote `input`, whose words it carries and its sender's id for
 * it. Another thread's message carries all that thread holds, unless it is its own agent's to its
 * worker (`ownWords`).
 */
export const writtenIn = (
  input: UserInput,
): Pick<
  MessageMetadata,
  | "author"
  | "clientMessageId"
  | "fromOutside"
  | "ownWords"
  | "quotesOthers"
  | "wordsBy"
  | "wordsFrom"
> => {
  const sender = input.origin?.threadId;
  const asOwn = input.ownWords?.some(({ of }) => of === sender) === true;
  const wordsFrom =
    sender === undefined
      ? input.wordsFrom
      : [...new Set([...(asOwn ? [] : [sender]), ...(input.wordsFrom ?? [])])];
  return {
    ...(input.author === undefined ? {} : { author: input.author }),
    ...(wordsFrom === undefined ? {} : { wordsFrom }),
    ...(input.wordsBy === undefined ? {} : { wordsBy: input.wordsBy }),
    ...(input.ownWords === undefined ? {} : { ownWords: input.ownWords }),
    ...(input.quotesOthers === true ? { quotesOthers: true } : {}),
    ...(input.fromOutside === true ? { fromOutside: true } : {}),
    ...(input.clientMessageId === undefined ? {} : { clientMessageId: input.clientMessageId }),
  };
};

/** The user message a turn opens with. */
export const userMessage = (
  input: UserInput,
  messageId: string,
  turnId: TurnId,
  createdAt: number,
): GramUIMessage => ({
  id: messageId,
  role: "user",
  parts: userParts(input, messageId),
  metadata: {
    turnId,
    createdAt,
    agentMessageIds: [messageId],
    ...writtenIn(input),
  },
});

/**
 * `message` with who sent it (`metadata.sentBy`): the signed-in person this call is made for, on a
 * message a person typed. Unchanged where nobody is signed in, and for any other message.
 */
export const withSender = (message: GramUIMessage): Effect.Effect<GramUIMessage> =>
  Effect.map(ActingPerson, (person) =>
    person === undefined || message.metadata?.author !== "user"
      ? message
      : { ...message, metadata: { ...message.metadata, sentBy: person } },
  );

/**
 * The line the agent reads above a message an embedding host sent from one of its conversations:
 * where it came from, and how to answer there. A thread that doesn't own the conversation (another
 * one does) is told not to answer it itself.
 */
export const conversationHeader = (conversation: ConversationRef, owned: boolean): string => {
  const where =
    conversation.label === undefined
      ? `conversation ${conversation.id}`
      : `${conversation.label} (conversation ${conversation.id})`;
  return owned
    ? `[From ${where}. Answer there with the \`reply\` tool, naming this conversation; what you write in this chat isn't posted there.]`
    : `[From ${where}, which another thread answers. Don't reply there; pass on what matters with \`send_message\`.]`;
};

/**
 * Whether the agent runs `text` as one of its commands, which it does only where the text starts
 * with one its session has said it takes (`commands`), which it says before it is sent anything.
 */
export const runsCommand = (
  text: string,
  commands: ReadonlyArray<SlashCommand> | undefined,
): boolean => {
  const [, name, after] = /^\s*\/([^\s/]+)(?=\s|$)([^]*)$/.exec(text) ?? [];
  if (name === undefined) return false;
  const command = commands?.find((each) => each.name === name || each.aliases?.includes(name));
  return command !== undefined && (command.alone !== true || after?.trim() === "");
};

const SAID_ABOVE =
  /(^|[\n\r\v\f\u0085\u2028\u2029])((?:[^\S\n\r\v\f\u2028\u2029]|\p{Cf})*)(?=\[\s*(?:Written by|From|User is in:)\s)/giu;

const quotingLinesAbove = (text: string) => text.replace(SAID_ABOVE, "$1$2> ");

/**
 * The line the agent reads above a message an embedding host wrote for a named person: their name
 * on one line, with nothing in it that could close the line or open another. None for a name with
 * nothing left.
 */
export const writerLine = (name: string): string | undefined => {
  const shown = name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}[\]]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return shown === "" ? undefined : `[Written by ${shown}.]`;
};

/**
 * What the agent reads of `stored`: its text below the lines Gram writes above it. A command goes
 * without its writer's name, as the agent runs one only at a message's start, so each of its lines
 * that reads as one of Gram's is quoted.
 */
export const inputForAgent = (
  store: Pick<ThreadStoreShape, "getThread">,
  threadId: ThreadId,
  stored: UserInput,
  commands?: ReadonlyArray<SlashCommand>,
): Effect.Effect<UserInput> => {
  const {
    author: _,
    wordsFrom: _words,
    wordsBy: _by,
    ownWords: _own,
    quotesOthers: _quotes,
    fromOutside: _outside,
    clientMessageId: _clientMessageId,
    writtenBy,
    screen,
    ...named
  } = stored;
  const asCommand =
    writtenBy !== undefined &&
    stored.conversation === undefined &&
    runsCommand(stored.text, commands);
  const writer = writtenBy === undefined || asCommand ? undefined : writerLine(writtenBy);
  const said = asCommand ? { ...named, text: quotingLinesAbove(named.text) } : named;
  const lines = [
    ...(screen === undefined ? [] : [screenLine(screen)]),
    ...(writer === undefined ? [] : [writer]),
  ];
  const { conversation, ...rest } =
    lines.length === 0 ? said : { ...said, text: `${lines.join("\n")}\n${said.text}` };
  if (conversation !== undefined) {
    return store.getThread(threadId).pipe(
      Effect.option,
      Effect.map((thread) => ({
        ...rest,
        text: `${conversationHeader(
          conversation,
          (Option.getOrUndefined(thread)?.conversations ?? []).some(
            (each) => each.id === conversation.id,
          ),
        )}\n${rest.text}`,
      })),
    );
  }
  const input = rest;
  const origin = input.origin;
  if (origin === undefined) return Effect.succeed(input);
  return store.getThread(threadId).pipe(
    Effect.option,
    Effect.map((thread) =>
      fromOwnOrchestrator(origin, Option.getOrUndefined(thread)?.spawnedBy)
        ? input
        : { ...input, text: fenceThreadMessage(origin, input.text) },
    ),
  );
};
