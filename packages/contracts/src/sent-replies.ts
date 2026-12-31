import type { Thread } from "./domain.ts";
import { streamLinesOf } from "./feature-cards.ts";
import type { OrchestrationDigest } from "./orchestration.ts";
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

/**
 * Whether a thread answers its person with `message_user`: an orchestrator, whose other words are
 * its working notes, or a thread whose profile says so. A profile's own say goes first: without
 * `replies`, its host reads the closing words, an orchestrator's too.
 */
export const sendsReplies = (thread: Pick<Thread, "profile" | "role">): boolean =>
  thread.profile === undefined ? thread.role === "orchestrator" : thread.profile.replies === "sent";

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

/** How a note begins that the app a thread runs in wrote for its agent. */
export const APP_NOTE = "A note from the app this workspace runs in.";

/** Whether the app the workspace runs in wrote this user-role message, for the agent to read. */
export const isAppNote = (message: Pick<GramUIMessage, "role" | "parts" | "metadata">) =>
  message.role === "user" &&
  message.metadata?.author === "server" &&
  message.parts.some((part) => part.type === "text" && part.text.startsWith(APP_NOTE));

const BOOKKEEPING_AFTER_AN_ANSWER: ReadonlySet<string> = new Set([
  "TodoWrite",
  "ToolSearch",
  "TaskCreate",
  "TaskUpdate",
  ...[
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
    "send_file",
    "memory_write",
    "memory_append",
    "memory_edit",
    "show_widget",
    "show_mock",
    "show_panel",
  ].map((name) => `mcp__gram__${name}`),
]);

const BRINGS_THE_THREAD_BACK: ReadonlySet<string> = new Set(
  [
    "schedule_wake",
    "spawn_worker",
    "send_message",
    "merge_when_ready",
    "pr_monitor",
    "pr_review_monitor",
    "run_monitor",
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
      message.metadata?.initiator === "agent" ||
      (turnId === undefined
        ? message.role === "user"
        : turnId !== current && (message.role === "user" || current !== undefined));
    if (opens || turns.length === 0) turns.push([]);
    turns.at(-1)!.push(message);
    current = turnId ?? (opens ? undefined : current);
  }
  return turns;
};

/**
 * The messages of the thread's last turn, its prompt included and subagents' left out. A reply that
 * names no turn belongs to the one before it, unless the agent started it on its own; a prompt that
 * names none opens one.
 */
export const lastTurnOf = <M extends Message>(messages: ReadonlyArray<M>): ReadonlyArray<M> =>
  turnsOf(messages).at(-1) ?? [];

/** Whether a person wrote this message, rather than Gram or another thread. */
export const isFromPerson = (message: Message): boolean =>
  message.role === "user" &&
  message.metadata?.author !== "server" &&
  !message.parts.some((part) => part.type === "data-thread-origin");

const NOTICES: ReadonlySet<string> = new Set([
  "data-thread-origin",
  "data-orchestration-digest",
  "data-review-notice",
  "data-human-review-notice",
  "data-idle-compact",
]);

/** Whether a digest, a review, another thread or a compaction is what this prompt brings. */
export const isNoticePrompt = (message: Message): boolean =>
  message.role === "user" && message.parts.some((part) => NOTICES.has(part.type));

const openedByNotice = (turn: ReadonlyArray<Message>): boolean =>
  turn[0] !== undefined && isNoticePrompt(turn[0]);

const failed = (messages: ReadonlyArray<Message>): boolean =>
  messages.some((message) => message.parts.some((part) => part.type === "data-agent-error"));

const COMMAND = /^\s*\/[a-z][\w:-]*(?:\s|$)/iu;

const commandThatPrintedNothing = (turn: ReadonlyArray<Message>): boolean =>
  turn.some((message) => message.role === "user") &&
  turn.every((message) =>
    message.role === "user"
      ? message.parts.some((part) => part.type === "text" && COMMAND.test(part.text))
      : !message.parts.some((part) => part.type === "text" || toolName(part) !== undefined),
  );

const told = (message: Message): boolean =>
  message.parts.some((part) => {
    const sent = sentMessageOf(part);
    return sent?.state === "sent" && sent.text.trim() !== "";
  });

const REPLY = "mcp__gram__reply";

const repliedOutside = (message: Message): boolean =>
  message.parts.some(
    (part) => toolName(part) === REPLY && "state" in part && part.state === "output-available",
  );

const leftWorkThatComesBack = (turn: ReadonlyArray<Message>): boolean =>
  turn.some((message) =>
    message.parts.some(
      (part) =>
        BRINGS_THE_THREAD_BACK.has(toolName(part) ?? "") &&
        "state" in part &&
        part.state === "output-available",
    ),
  );

/**
 * The conversation from the message still to be answered on: the person's last, past any command
 * that printed nothing, or the reminder sent for it. Empty where neither is there.
 */
export const sinceAsked = <M extends Message>(messages: ReadonlyArray<M>): ReadonlyArray<M> => {
  const own = turnsOf(messages)
    .filter((turn) => !commandThatPrintedNothing(turn))
    .flat();
  const asked = own.findLastIndex((message) => isFromPerson(message) || isReplyReminder(message));
  return asked === -1 ? [] : own.slice(asked);
};

/**
 * Whether a person is still without an answer now that the thread's last turn is over, the
 * reminder's turn included: nothing since their last message answered it. A transcript of what was
 * sent has to say so. That message can be some turns back, where the agent promised another and
 * then worked on by itself; a command that printed nothing asked for none. Not owed yet where the
 * agent told them something and left work under way that will bring it back, or told them in answer
 * to the reminder, not after a turn that failed, whose error says so, and not where it answered in
 * the conversation outside Gram that the message came from. A turn a notice opened may
 * end quietly once they were told something; before that, what was owed as it opened still is.
 */
export const endedUnanswered = (messages: ReadonlyArray<Message>): boolean => {
  const since = sinceAsked(messages);
  if (since.length === 0) return false;
  const turns = turnsOf(since);
  const last = turns.at(-1)!;
  const sentSome = since.some(told);
  if (openedByNotice(last))
    return (
      !sentSome &&
      !turnReply(last).answered &&
      !failed(last) &&
      endedUnanswered(turns.slice(0, -1).flat())
    );
  return !(
    turns.some((turn) => turnReply(turn).answered || turn.some(repliedOutside)) ||
    failed(since.slice(since.findLastIndex((message) => message.role === "user"))) ||
    (sentSome && isReplyReminder(since[0]!)) ||
    ((sentSome || turnReply(last).closing !== undefined) && leftWorkThatComesBack(last))
  );
};

/**
 * Whether a thread that answers with `message_user` is owed the reminder for the turn that just
 * ended: the person still has no answer, and the thread wasn't reminded of it before.
 */
export const replyDue = (messages: ReadonlyArray<Message>): boolean =>
  endedUnanswered(messages) && !sinceAsked(messages).some(isReplyReminder);

type News = "failed" | "other" | "none";

const digestIn = (message: Message): OrchestrationDigest | undefined =>
  message.parts.find((part) => part.type === "data-orchestration-digest")?.data;

const newsOf = (digest: OrchestrationDigest, previous: OrchestrationDigest | undefined): News => {
  const kinds = streamLinesOf(digest, previous).map((line) => line.kind);
  if (kinds.some((kind) => kind === "failed" || kind === "paused")) return "failed";
  return kinds.length > 0 ||
    digest.variant === "boot" ||
    digest.variant === "away" ||
    digest.userAwayMinutes !== undefined ||
    digest.reports.length > 0 ||
    (digest.questions?.triage.length ?? 0) > 0
    ? "other"
    : "none";
};

const newsByMessage = (messages: ReadonlyArray<Message>): ReadonlyMap<string, News> => {
  const news = new Map<string, News>();
  let previous: OrchestrationDigest | undefined;
  for (const message of messages) {
    const digest = digestIn(message);
    if (digest === undefined) continue;
    news.set(message.id, newsOf(digest, previous));
    previous = digest;
  }
  return news;
};

const exchangesOf = (
  turn: ReadonlyArray<Message>,
  news: ReadonlyMap<string, News>,
): ReadonlyArray<ReadonlyArray<Message>> => {
  const exchanges: Array<Array<Message>> = [[]];
  for (const message of turn) {
    const opens = isFromPerson(message) || news.get(message.id) === "failed";
    if (opens && exchanges.at(-1)!.length > 0) exchanges.push([]);
    exchanges.at(-1)!.push(message);
  }
  return exchanges;
};

const gramTools = (...names: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set(names.map((name) => `mcp__gram__${name}`));

const ACTS_FOR_GOOD = gramTools("merge_when_ready", "set_auto_merge", "report_issue");
const RAISED_TO_THEM = gramTools("notify_user", "forward_question");
const FILED_FOR_THEM = gramTools("ask_user", "wait_on_user");

const calls = (exchange: ReadonlyArray<Message>, names: ReadonlySet<string>): boolean =>
  exchange.some((message) => message.parts.some((part) => names.has(toolName(part) ?? "")));

const sendFailed = (exchange: ReadonlyArray<Message>): boolean =>
  exchange.some((message) => message.parts.some((part) => sentMessageOf(part)?.state === "failed"));

const notedOnly = (
  exchange: ReadonlyArray<Message>,
  news: ReadonlyMap<string, News>,
  sends: boolean,
): boolean => {
  const brought = exchange.flatMap((message) =>
    message.role === "user" ? [news.get(message.id)] : [],
  );
  if (brought.length === 0 || brought.some((each) => each === undefined || each === "failed"))
    return false;
  if (sendFailed(exchange) || calls(exchange, ACTS_FOR_GOOD) || calls(exchange, RAISED_TO_THEM))
    return false;
  return sends || (brought.every((each) => each === "none") && !calls(exchange, FILED_FOR_THEM));
};

/**
 * Where each finished turn left its answer in plain words, by message id: the first part of that
 * message's text to show. What the agent wrote before the person wrote into its turn counts only as
 * an answer, not for want of better.
 *
 * An orchestrator's notes on its digests are no answer, and are left out: once it sends its
 * messages, all of them; before it did, those on digests that brought nothing for the person. Kept
 * whatever the digests say: words on a failure, words after a message that could not be sent, and
 * words beside a step that can't be undone or a notification. A failure steered into a turn starts
 * a new stretch of it, so a message sent before doesn't stand for the words on it.
 *
 * The last turn is left out while it runs (`running`), when nobody can say yet which of its words
 * are the answer.
 */
export const closingWords = (
  messages: ReadonlyArray<Message>,
  running: boolean,
): ReadonlyMap<string, number> => {
  const turns = turnsOf(messages);
  const news = newsByMessage(turns.flat());
  const words = new Map<string, number>();
  let sends = false;
  for (const turn of running ? turns.slice(0, -1) : turns) {
    sends ||= turn.some(told);
    const exchanges = exchangesOf(turn, news);
    exchanges.forEach((exchange, index) => {
      if (notedOnly(exchange, news, sends)) return;
      const { closing, answered } = turnReply(exchange);
      const last = index === exchanges.length - 1 || news.get(exchange[0]!.id) === "failed";
      if (closing !== undefined && (answered || last)) words.set(closing.messageId, closing.part);
    });
  }
  return words;
};

/**
 * Reads what each message of a conversation says to the person, as Markdown, for a view that quotes
 * it: the Inbox, the companion. Where the agent sends its messages, that is what it sent and the
 * closing words that stand in for it, and `""` for a message that is only its notes. Elsewhere it is
 * all the message's words.
 */
export const wordsToPerson = (messages: ReadonlyArray<Message>): ((message: Message) => string) => {
  const closings = messages.some(told) ? closingWords(messages, false) : undefined;
  return (message) =>
    message.parts
      .flatMap((part, index) => {
        const words = wordsOf(part);
        if (words === undefined) return [];
        if (closings === undefined || message.role !== "assistant" || part.type !== "text")
          return [words.trim()];
        const closing = closings.get(message.id);
        return closing !== undefined && index >= closing ? [words.trim()] : [];
      })
      .filter((words) => words !== "")
      .join("\n\n");
};
