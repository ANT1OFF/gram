import type { GramUIMessage } from "./ui-message.ts";
import { fieldsOf } from "./untyped-fields.ts";

/**
 * What a turn told the person who asked, read off its messages: what it sent them with
 * `message_user`, and what it said last where it left its answer in its closing words instead. A
 * transcript that shows only what the person was told and the server's reminder to a thread that
 * told them nothing both go by this, so they agree on what counts as an answer.
 */

/** The app tool that sends the person a message; its name in a transcript is {@link MESSAGE_USER}. */
export const MESSAGE_USER_TOOL = "message_user";
/** `message_user` as every agent's tool calls name it. */
export const MESSAGE_USER = `mcp__gram__${MESSAGE_USER_TOOL}`;

/**
 * What a thread that answers with `message_user` is sent when its turn ends having told the person
 * nothing. Sent once for a turn; see `replyDue`.
 */
export const REPLY_REMINDER =
  "Your turn ended without a message to the person, so they see nothing of it. Send the result now with `message_user`: what you found or did, or what stopped you and what you need from them, in the language they wrote in. Don't start new work.";

type Message = Pick<GramUIMessage, "id" | "role" | "parts" | "metadata">;
type Part = GramUIMessage["parts"][number];

/** One `message_user` call. */
export interface SentMessage {
  readonly text: string;
  /** The agent said another message follows this one. */
  readonly more: boolean;
  /** `sending` until the call returned; `failed` when it was refused, so the person has nothing. */
  readonly state: "sending" | "sent" | "failed";
}

const toolName = (part: Part): string | undefined =>
  part.type === "dynamic-tool"
    ? part.toolName
    : part.type.startsWith("tool-")
      ? part.type.slice("tool-".length)
      : undefined;

/** The message a `message_user` call sends, or `undefined` for any other part. */
export const sentMessageOf = (part: Part): SentMessage | undefined => {
  if (toolName(part) !== MESSAGE_USER || !("state" in part)) return undefined;
  const input = fieldsOf("input" in part ? part.input : undefined);
  const text = input.get("text");
  return {
    text: typeof text === "string" ? text : "",
    more: input.get("more") === true,
    state:
      part.state === "output-available"
        ? "sent"
        : part.state === "output-error" || part.state === "output-denied"
          ? "failed"
          : "sending",
  };
};

/**
 * What a part says in words: its text, or the message it sent the person. For whoever reads a
 * conversation for what was said in it (search, a summary, a title), who would otherwise miss the
 * answers of a thread that sends them.
 */
export const wordsOf = (part: Part): string | undefined => {
  if (part.type === "text") return part.text;
  const sent = sentMessageOf(part);
  return sent?.state === "sent" ? sent.text : undefined;
};

/** `message` with each message it sent the person as a text part too, after the call that sent it. */
export const withSentWords = (message: GramUIMessage): GramUIMessage =>
  message.role !== "assistant" ||
  !message.parts.some((part) => sentMessageOf(part)?.state === "sent")
    ? message
    : {
        ...message,
        parts: message.parts.flatMap((part): ReadonlyArray<Part> => {
          const sent = sentMessageOf(part);
          return sent?.state === "sent" ? [part, { type: "text", text: sent.text }] : [part];
        }),
      };

/** Whether Gram wrote this user-role message to remind the thread to answer. */
export const isReplyReminder = (message: Pick<GramUIMessage, "role" | "parts" | "metadata">) =>
  message.role === "user" &&
  message.metadata?.author === "server" &&
  message.parts.some((part) => part.type === "text" && part.text === REPLY_REMINDER);

const BOOKKEEPING_AFTER_AN_ANSWER: ReadonlySet<string> = new Set(
  [
    "set_title",
    "set_plan",
    "mark_chapter",
    "mark_completed",
    "set_unread",
    "notify_user",
    "wrap_up",
    "wait_on_user",
    "resolve_wait",
    "spawn_task",
    "dismiss_task",
  ].map((name) => `mcp__gram__${name}`),
);

const isWork = (part: Part): boolean => {
  const name = toolName(part);
  return name !== undefined && !BOOKKEEPING_AFTER_AN_ANSWER.has(name);
};

/** What one turn told the person. */
export interface TurnReply {
  /** Where its answer sits when it was left in plain words: that message's text from `part` on. */
  readonly closing: { readonly messageId: string; readonly part: number } | undefined;
  /** It sent its last word, or closed with words of its own; `false`: it stopped mid-way. */
  readonly answered: boolean;
}

/**
 * What the replies of one turn told the person. Words after the last sent message count as its
 * answer only where there is more to tell: nothing was sent, the last one promised another, or the
 * agent worked on after it. Otherwise they are the agent talking to itself ("I've sent the
 * summary."). Words that work followed are shown for want of better, but answer nothing.
 */
export const turnReply = (replies: ReadonlyArray<Message>): TurnReply => {
  const sent: Array<SentMessage> = [];
  let closing: TurnReply["closing"];
  let worked = false;
  let trailing = false;
  for (const message of replies) {
    if (message.role !== "assistant" || message.metadata?.parentToolUseId !== undefined) continue;
    message.parts.forEach((part, index) => {
      const own = sentMessageOf(part);
      if (own !== undefined) {
        if (own.state !== "sent" || own.text.trim() === "") return;
        sent.push(own);
        closing = undefined;
        worked = false;
        trailing = false;
      } else if (isWork(part)) {
        worked = true;
        trailing = false;
      } else if (part.type === "text" && part.text.trim() !== "") {
        if (!trailing || closing?.messageId !== message.id)
          closing = { messageId: message.id, part: index };
        trailing = true;
      }
    });
  }
  const last = sent.at(-1);
  if (last === undefined) return { closing, answered: trailing };
  if (last.more || worked) return { closing, answered: !last.more || trailing };
  return { closing: undefined, answered: true };
};

const turnsOf = <M extends Message>(
  messages: ReadonlyArray<M>,
): ReadonlyArray<ReadonlyArray<M>> => {
  const turns: Array<Array<M>> = [];
  let current: string | undefined;
  for (const message of messages) {
    if (message.metadata?.parentToolUseId !== undefined) continue;
    const turnId = message.metadata?.turnId;
    const opens =
      turnId === undefined
        ? message.role === "user"
        : turnId !== current && (message.role === "user" || current !== undefined);
    if (opens || turns.length === 0) turns.push([]);
    turns.at(-1)!.push(message);
    current = turnId ?? (opens ? undefined : current);
  }
  return turns;
};

/**
 * The messages of the thread's last turn, its prompt included and subagents' left out. A reply that
 * names no turn belongs to the one before it; a prompt that names none opens one.
 */
export const lastTurnOf = <M extends Message>(messages: ReadonlyArray<M>): ReadonlyArray<M> =>
  turnsOf(messages).at(-1) ?? [];

const fromPerson = (message: Message): boolean =>
  message.role === "user" &&
  message.metadata?.author !== "server" &&
  !message.parts.some((part) => part.type === "data-thread-origin");

/**
 * Whether a thread that answers with `message_user` is owed the reminder for the turn that just
 * ended: a person's message opened it, or came into it, and it told them nothing. The reminder's own
 * turn is owed none, nor is one a notice or another thread's message opened, which may end quietly.
 */
export const replyDue = (messages: ReadonlyArray<Message>): boolean => {
  const turn = lastTurnOf(messages);
  return turn.some(fromPerson) && !turnReply(turn).answered;
};

/**
 * Whether the thread's last turn, now over, left a person without an answer, the reminder's turn
 * included: what a transcript of what was sent has to say in so many words.
 */
export const endedUnanswered = (messages: ReadonlyArray<Message>): boolean => {
  const turn = lastTurnOf(messages);
  return (turn.some(fromPerson) || turn.some(isReplyReminder)) && !turnReply(turn).answered;
};

/**
 * Where each finished turn left its answer in plain words, by message id: the first part of that
 * message's text to show. The last turn is left out while it runs (`running`), when nobody can say
 * yet which of its words are the answer.
 */
export const closingWords = (
  messages: ReadonlyArray<Message>,
  running: boolean,
): ReadonlyMap<string, number> => {
  const turns = turnsOf(messages);
  const words = new Map<string, number>();
  for (const turn of running ? turns.slice(0, -1) : turns) {
    const { closing } = turnReply(turn);
    if (closing !== undefined) words.set(closing.messageId, closing.part);
  }
  return words;
};
