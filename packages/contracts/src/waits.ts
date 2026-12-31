import * as Schema from "effect/Schema";
import { repoFromPrUrl } from "./git.ts";
import { MessageId, ThreadId } from "./ids.ts";

/**
 * What waits on the user: things the user owes a thread outside the
 * conversation, such as a draft to send, a link to review or a step only they can take. Only these
 * deliverables are stored, as `WaitItem`s. Questions and pending requests keep their own stores and
 * are folded into a `WaitView` when a surface lists them.
 */

/** The longest a title is, as the tray's line shows it. */
export const WAIT_TITLE_MAX = 80;
/** The longest a body is: why the item waits, or what it is. */
export const WAIT_BODY_MAX = 500;
/** The longest text Copy puts on the clipboard. */
export const WAIT_COPY_MAX = 20_000;
/**
 * The most items one thread keeps open; the next is refused until one is resolved or updated.
 */
export const MAX_OPEN_WAITS = 12;
/** How long an item the helper resolved offers Undo in the tray. */
export const HELPER_RESOLVE_UNDO_MS = 10 * 60_000;
/**
 * How long the tray offers Undo after the user's Done or Dismiss. The thread that raised the item
 * is told only once this has passed, so an Undo inside it sends nothing.
 */
export const WAIT_RESOLVE_UNDO_MS = 10_000;

/** An item of a thread's Waiting on you; unique within the thread. */
export const WaitId = Schema.NonEmptyString.pipe(Schema.brand("WaitId"));
export type WaitId = typeof WaitId.Type;

/**
 * What the user is to do: send a `draft` elsewhere, read or approve a `review` link, make a
 * `decision` the agent can't, or take an `action` only they can. A stored literal: never removed.
 */
export const WaitKind = Schema.Literals(["draft", "review", "decision", "action"]);
export type WaitKind = typeof WaitKind.Type;

/** Who added an item: the agent (`wait_on_user`), the helper model, or the user. Stored. */
export const WaitSource = Schema.Literals(["agent", "helper", "user"]);
export type WaitSource = typeof WaitSource.Type;

/** Who resolved an item: `gram` where its pull request was merged or closed (`waitPrOf`). Stored. */
export const WaitResolver = Schema.Literals(["agent", "user", "helper", "gram"]);
export type WaitResolver = typeof WaitResolver.Type;

/**
 * How a resolved item ended: `done` by the user (or by the agent, or the helper from the user's own
 * words), `dismissed` by the user as no longer making sense, without doing it, or `withdrawn` by
 * the thread that added it or its orchestrator. Stored; absent on a resolved item is `done`, as
 * every item resolved before endings were is.
 */
export const WaitEnding = Schema.Literals(["done", "dismissed", "withdrawn"]);
export type WaitEnding = typeof WaitEnding.Type;

/** What an item said before an edit: its content, as `WaitChange.from` keeps it. */
export const WaitContent = Schema.Struct({
  kind: WaitKind,
  title: Schema.String,
  body: Schema.optionalKey(Schema.String),
  copy: Schema.optionalKey(Schema.String),
  link: Schema.optionalKey(Schema.String),
});
export type WaitContent = typeof WaitContent.Type;

/** The most changes an item keeps in `history`; past it the oldest are forgotten. */
export const WAIT_HISTORY_MAX = 10;

/**
 * One change to an item after it was added: an edit in place, with what it said `from`, or its
 * deletion. `thread` names the thread that made it when another than the item's own: its
 * orchestrator. Stored.
 */
export const WaitChange = Schema.Struct({
  /** Epoch ms. */
  at: Schema.Number,
  by: WaitResolver,
  thread: Schema.optionalKey(ThreadId),
  change: Schema.Literals(["edited", "deleted"]),
  from: Schema.optionalKey(WaitContent),
});
export type WaitChange = typeof WaitChange.Type;

/** One deliverable waiting on the user, as `wait_items` stores it. */
export const WaitItem = Schema.Struct({
  id: WaitId,
  kind: WaitKind,
  /** The tray's line: "Teams message to Kari: rollout". Plain text. */
  title: Schema.String,
  /** Why it waits, or what it is; plain text, shown on the expanded row. */
  body: Schema.optionalKey(Schema.String),
  /** The exact text Copy puts on the clipboard; absent, Copy takes it from the anchored message. */
  copy: Schema.optionalKey(Schema.String),
  /** An http(s) link Open opens. */
  link: Schema.optionalKey(Schema.String),
  /** Its `link` is a pull request, but it goes on waiting once that is merged or closed. */
  keepAfterMerge: Schema.optionalKey(Schema.Literal(true)),
  /**
   * What Gram last saw of the pull request it links to (`waitPrOf`): only one seen `open` while the
   * item waited ends it. `ended` was over before the item, or the item was opened again after it.
   */
  prSeen: Schema.optionalKey(Schema.Literals(["open", "ended"])),
  source: WaitSource,
  /** Epoch ms. */
  createdAt: Schema.Number,
  /** Epoch ms of the last update in place; absent until one. */
  updatedAt: Schema.optionalKey(Schema.Number),
  /** The message it was added in, for Jump to; absent when there is none. */
  messageId: Schema.optionalKey(MessageId),
  /** Epoch ms; absent while it waits. */
  resolvedAt: Schema.optionalKey(Schema.Number),
  resolvedBy: Schema.optionalKey(WaitResolver),
  /** What the resolver said about it ("sent in Teams"), or why it was dismissed or withdrawn. */
  note: Schema.optionalKey(Schema.String),
  /** How it ended, while resolved (`WaitEnding`); absent is `done`. */
  ending: Schema.optionalKey(WaitEnding),
  /**
   * The thread that resolved it when another than its own: its orchestrator, withdrawing a
   * worker's item. Absent when the item's own thread, the user or the helper resolved it.
   */
  resolverThread: Schema.optionalKey(ThreadId),
  /**
   * Proposed by the helper model of an older build and never kept. The helper no longer suggests
   * items: the server drops these on read, and `waitIsKept` leaves them out of an older server's.
   */
  suggested: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Bumped on every change to the item, an update in place, Done and Undo alike, so whoever read it
   * can tell it changed since; absent is 0.
   */
  revision: Schema.optionalKey(Schema.Int),
  /**
   * How many times it was opened again after it ended, absent at none: each time it waits as an ask
   * of its own, since a receiver never opens a settled one (`docs/EMBEDDING.md`, "Waiting on you as
   * asks").
   */
  reopened: Schema.optionalKey(Schema.Int),
  /**
   * The signed-in person it waits on, where the server knew one when it was added: who typed the
   * thread's latest message for an item the agent or the helper added, who added it for the
   * user's own. Absent, it waits on anyone, which is every item of a server nobody signs in to.
   * Never changed afterwards.
   */
  person: Schema.optionalKey(Schema.String),
  /**
   * Epoch ms it was deleted: resolved (`withdrawn` when it was still open) and kept only as the
   * record of what it was, left out of every list. Absent on an item never deleted.
   */
  deletedAt: Schema.optionalKey(Schema.Number),
  /** Its edits and its deletion, oldest first, the last `WAIT_HISTORY_MAX`; absent until one. */
  history: Schema.optionalKey(Schema.Array(WaitChange)),
});
export type WaitItem = typeof WaitItem.Type;

/** The start of the ask id of every item of Waiting on you. */
export const WAIT_ASK_PREFIX = "wt:";

/**
 * The ask id of `item` of `threadId`'s Waiting on you: `wt:<threadId>:w-1a2b3c4d`, and with
 * `.<n>` after it once the item was opened again `n` times (`WaitItem.reopened`).
 */
export const waitAskId = (threadId: ThreadId, item: Pick<WaitItem, "id" | "reopened">): string =>
  `${WAIT_ASK_PREFIX}${threadId}:${item.id}${item.reopened === undefined ? "" : `.${item.reopened}`}`;

/** What `item` says now, as a `WaitChange.from` keeps it. */
export const waitContentOf = (item: WaitItem): WaitContent => ({
  kind: item.kind,
  title: item.title,
  ...(item.body === undefined ? {} : { body: item.body }),
  ...(item.copy === undefined ? {} : { copy: item.copy }),
  ...(item.link === undefined ? {} : { link: item.link }),
});

/** `history` with `change` after it, the last `WAIT_HISTORY_MAX` kept. */
export const withWaitChange = (
  history: ReadonlyArray<WaitChange> | undefined,
  change: WaitChange,
): ReadonlyArray<WaitChange> => [...(history ?? []), change].slice(-WAIT_HISTORY_MAX);

/** The item's latest change, if it has one. */
export const lastWaitChange = (item: Pick<WaitItem, "history">): WaitChange | undefined =>
  item.history?.at(-1);

/**
 * Whether `item` is on `reader`'s Waiting on you: their own, and the ones for anyone. A reader
 * who isn't signed in (`undefined`) is the one person of their server, and every item is theirs.
 */
export const waitIsFor = (item: Pick<WaitItem, "person">, reader: string | undefined): boolean =>
  reader === undefined || item.person === undefined || item.person === reader;

/** `items` as `reader` lists them (`waitIsFor`); the same array when all of them are. */
export const waitsFor = <Item extends Pick<WaitItem, "person">>(
  items: ReadonlyArray<Item>,
  reader: string | undefined,
): ReadonlyArray<Item> =>
  items.every((item) => waitIsFor(item, reader))
    ? items
    : items.filter((item) => waitIsFor(item, reader));

/** Whether `item` still waits on the user. */
export const waitIsOpen = (item: Pick<WaitItem, "resolvedAt">): boolean =>
  item.resolvedAt === undefined;

/**
 * The pull request `item` waits on, so that it ends with it: what an agent asked the user to review
 * or do, linked to one on github.com, unless it is to outlive the merge (`keepAfterMerge`).
 */
export const waitPrOf = (item: {
  readonly kind: WaitKind;
  readonly link?: string | undefined;
  readonly keepAfterMerge?: boolean | undefined;
  readonly source?: WaitSource | undefined;
}): { readonly repo: string; readonly number: number } | undefined => {
  if (item.kind !== "review" && item.kind !== "action") return undefined;
  if (item.keepAfterMerge === true || (item.source ?? "agent") !== "agent") return undefined;
  const link = item.link?.trim() ?? "";
  const number = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)(?:[/?#]|$)/iu.exec(link)?.[1];
  const repo = repoFromPrUrl(link);
  return number === undefined || repo === undefined ? undefined : { repo, number: Number(number) };
};

/** How `item` ended, or `undefined` while it waits. */
export const waitEndingOf = (
  item: Pick<WaitItem, "resolvedAt" | "ending">,
): WaitEnding | undefined => (item.resolvedAt === undefined ? undefined : (item.ending ?? "done"));

/** Whether `item` counts: open, and not an older build's helper suggestion (`suggested`). */
export const waitIsKept = (item: Pick<WaitItem, "resolvedAt" | "suggested">): boolean =>
  waitIsOpen(item) && item.suggested !== true;

/**
 * The `data-wait` part in the transcript where an item was added: its line, restyled as it is
 * resolved. `revised` means a later update moved the item to another message.
 */
export const WaitDataSchema = Schema.Struct({
  id: WaitId,
  kind: WaitKind,
  title: Schema.String,
  state: Schema.Literals(["open", "done", "revised"]),
  /** Epoch ms it was resolved, while `done`. */
  resolvedAt: Schema.optionalKey(Schema.Number),
  resolvedBy: Schema.optionalKey(WaitResolver),
  /**
   * While `done`, when it wasn't done: `dismissed` or `withdrawn`. A separate key, so a client that
   * knows only the three states still draws it as resolved.
   */
  ending: Schema.optionalKey(Schema.Literals(["dismissed", "withdrawn"])),
});
export type WaitData = typeof WaitDataSchema.Type;

/** The chip an item draws where it was added, in the state the item is in. */
export const waitData = (item: WaitItem, state?: "revised"): WaitData => ({
  id: item.id,
  kind: item.kind,
  title: item.title,
  state: state ?? (waitIsOpen(item) ? "open" : "done"),
  ...(item.resolvedAt === undefined ? {} : { resolvedAt: item.resolvedAt }),
  ...(item.resolvedBy === undefined ? {} : { resolvedBy: item.resolvedBy }),
  ...(state === undefined && (item.ending === "dismissed" || item.ending === "withdrawn")
    ? { ending: item.ending }
    : {}),
});

/** Where a `WaitView` row comes from: a stored item's source, or a store it is folded in from. */
export const WaitViewSource = Schema.Literals(["agent", "helper", "user", "question", "request"]);
export type WaitViewSource = typeof WaitViewSource.Type;

/** A row's kind: a stored item's, or an open question's, or a pending request's. */
export const WaitViewKind = Schema.Literals([
  "draft",
  "review",
  "decision",
  "action",
  "question",
  "approval",
  "plan",
]);
export type WaitViewKind = typeof WaitViewKind.Type;

/**
 * One row of Waiting on you, the read model the tray, the sidebar count and the Work list all list.
 * Each action still goes to its source's own answer path.
 */
export const WaitView = Schema.Struct({
  /** `w:<threadId>:<id>` for a stored item, `q:<workspaceId>:<questionId>`, `r:<threadId>:<requestId>`. */
  key: Schema.String,
  /** Where it lives; for a question, the orchestrator. */
  threadId: ThreadId,
  source: WaitViewSource,
  kind: WaitViewKind,
  title: Schema.String,
  /** One line, plain text. */
  preview: Schema.optionalKey(Schema.String),
  /** Epoch ms. */
  createdAt: Schema.Number,
  /** Jump to's target. */
  messageId: Schema.optionalKey(MessageId),
});
export type WaitView = typeof WaitView.Type;

/** A stored item's row, with a one-line preview from its body or its copy text. */
export const waitViewOf = (threadId: ThreadId, item: WaitItem): WaitView => {
  const preview = (item.body ?? item.copy)?.replace(/\s+/gu, " ").trim();
  return {
    key: `w:${threadId}:${item.id}`,
    threadId,
    source: item.source,
    kind: item.kind,
    title: item.title,
    ...(preview === undefined || preview === "" ? {} : { preview }),
    createdAt: item.createdAt,
    ...(item.messageId === undefined ? {} : { messageId: item.messageId }),
  };
};

/**
 * Agent-written text as plain left-to-right text: bidirectional overrides, isolates and invisible
 * spaces are dropped, so it can't reorder or hide what the row says, and other control characters
 * become spaces. `multiline` keeps line breaks and tabs, for a body or the text Copy copies.
 */
export const plainWaitText = (text: string, multiline = false): string => {
  const visible = text.replace(
    /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu,
    "",
  );
  return multiline
    ? visible.replace(/\r\n?/gu, "\n").replace(/[^\P{Cc}\n\t]+/gu, " ")
    : visible.replace(/\p{Cc}+/gu, " ").trim();
};

/** Whether `link` is one Open may open: an absolute http(s) URL. */
export const isWaitLink = (link: string): boolean => {
  try {
    const url = new URL(link);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};

/** The longest a title made from a message is, as "Add to Waiting on you" names it. */
export const WAIT_TITLE_FROM_MESSAGE_MAX = 60;

const LINE_MARKER = /^(?:#{1,6}[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t])/u;
const FENCE_LINE = /^(?:`{3}|~{3})/u;

const unmarked = (line: string): string => {
  let rest = line.trimStart();
  for (let marker = LINE_MARKER.exec(rest); marker !== null; marker = LINE_MARKER.exec(rest)) {
    rest = rest.slice(marker[0].length).trimStart();
  }
  return rest;
};

/**
 * The title of an item the user adds from a message: its first line with text, without the
 * Markdown that opens a heading, quote or list item, and not a fence's own line, plain and clipped
 * to `WAIT_TITLE_FROM_MESSAGE_MAX`. `undefined` for a message with no text.
 */
export const waitTitleOf = (text: string): string | undefined => {
  for (const raw of text.split("\n")) {
    const marked = unmarked(raw);
    if (FENCE_LINE.test(marked)) continue;
    const line = plainWaitText(marked.replace(/[*_`]+/gu, ""));
    if (line === "") continue;
    return line.length <= WAIT_TITLE_FROM_MESSAGE_MAX
      ? line
      : `${line.slice(0, WAIT_TITLE_FROM_MESSAGE_MAX - 1).trimEnd()}…`;
  }
  return undefined;
};

const quotedTitle = (title: string) =>
  JSON.stringify(title).replace(/</gu, "\\u003c").replace(/>/gu, "\\u003e");

const named = (items: ReadonlyArray<WaitItem>) =>
  items.map((item) => `${quotedTitle(item.title)} (${item.id})`).join(", ");

const namedWhy = (items: ReadonlyArray<WaitItem>) =>
  items
    .map(
      (item) =>
        `${quotedTitle(item.title)} (${item.id})${item.note === undefined ? "" : `, saying ${quotedTitle(item.note)}`}`,
    )
    .join(", ");

const editedByOrchestrator = (item: WaitItem): boolean => {
  const last = lastWaitChange(item);
  return last?.change === "edited" && last.thread !== undefined;
};

/**
 * What Gram tells the agent of Waiting on you, with the user's
 * next message. `news` are the items whose state the agent hasn't heard: resolved by the user, the
 * helper or its orchestrator, each told by how it ended (`WaitEnding`) or as deleted, edited by its
 * orchestrator, added or kept by the user, or reopened after the agent was told they were done. The rest of `open` follows as still
 * waiting. `others` are the news not known to be the user's own doing, told as that.
 * `undefined` without news.
 */
export const waitNoteText = (
  news: ReadonlyArray<WaitItem>,
  open: ReadonlyArray<WaitItem>,
  others: ReadonlySet<WaitId> = new Set(),
): string | undefined => {
  if (news.length === 0) return undefined;
  const told = (
    items: ReadonlyArray<WaitItem>,
    did: string,
    names: (items: ReadonlyArray<WaitItem>) => string,
  ) => {
    const users = items.filter((item) => !others.has(item.id));
    const rest = items.filter((item) => others.has(item.id));
    return [
      users.length === 0 ? undefined : `The user ${did}: ${names(users)}.`,
      rest.length === 0 ? undefined : `Someone who may not be the user ${did}: ${names(rest)}.`,
    ];
  };
  const fresh = new Set(news.map((item) => item.id));
  const resolved = news.filter((item) => !waitIsOpen(item));
  const byOrchestrator = resolved.filter((item) => item.resolverThread !== undefined);
  const withPr = resolved.filter((item) => item.resolvedBy === "gram");
  const byUser = resolved.filter(
    (item) => item.resolverThread === undefined && item.resolvedBy !== "gram",
  );
  const done = byUser.filter((item) => waitEndingOf(item) === "done");
  const inferred = done.filter((item) => item.resolvedBy === "helper");
  const marked = done.filter((item) => item.resolvedBy !== "helper");
  const dismissed = byUser.filter((item) => waitEndingOf(item) === "dismissed");
  const deleted = byOrchestrator.filter((item) => item.deletedAt !== undefined);
  const withdrawn = byOrchestrator.filter(
    (item) => waitEndingOf(item) === "withdrawn" && item.deletedAt === undefined,
  );
  const doneThere = byOrchestrator.filter(
    (item) => waitEndingOf(item) !== "withdrawn" && item.deletedAt === undefined,
  );
  const openNews = news.filter(waitIsOpen);
  const editedThere = openNews.filter((item) => editedByOrchestrator(item));
  const added = openNews.filter((item) => !editedByOrchestrator(item) && item.source !== "agent");
  const reopened = openNews.filter(
    (item) => !editedByOrchestrator(item) && item.source === "agent",
  );
  const still = open.filter((item) => !fresh.has(item.id));
  const sentences = [
    ...told(marked, "marked done", named),
    inferred.length === 0
      ? undefined
      : `Gram took the user’s message as marking done: ${named(inferred)}.`,
    withPr.length === 0
      ? undefined
      : `Gram took off the user's list, with the pull request it linked to: ${namedWhy(withPr)}.`,
    ...told(dismissed, "dismissed, without doing it, as no longer needed", namedWhy),
    withdrawn.length === 0
      ? undefined
      : `Your orchestrator withdrew from the user's list: ${namedWhy(withdrawn)}.`,
    deleted.length === 0
      ? undefined
      : `Your orchestrator deleted from the user's list: ${namedWhy(deleted)}.`,
    doneThere.length === 0 ? undefined : `Your orchestrator marked done: ${namedWhy(doneThere)}.`,
    editedThere.length === 0
      ? undefined
      : `Your orchestrator edited, so it now reads: ${named(editedThere)}.`,
    ...told(added, "added to Waiting on you, to act on themselves", named),
    ...told(reopened, "reopened", named),
    still.length === 0 ? undefined : `Still waiting: ${named(still)}.`,
  ].filter((sentence) => sentence !== undefined);
  return sentences.join(" ");
};

/** A note as it follows the user's text, fenced so the agent reads it as Gram's. */
export const fenceWaitNote = (note: string): string => `<gram-note>${note}</gram-note>`;

/** The `data-wait-note` part of a user message: what Gram told the agent with it. */
export const WaitNoteDataSchema = Schema.Struct({
  /** The note as the agent read it, after the user's text. */
  text: Schema.String,
});
export type WaitNoteData = typeof WaitNoteDataSchema.Type;

/**
 * Which items a list answers: the open ones, or with `all` the resolved ones kept too. Deleted
 * ones (`WaitItem.deletedAt`) are in neither.
 */
export const WaitListState = Schema.Literals(["open", "all"]);
export type WaitListState = typeof WaitListState.Type;
