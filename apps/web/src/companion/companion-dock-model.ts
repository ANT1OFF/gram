import type { PendingRequest, ThreadId, ThreadStatus } from "@gram/contracts";
import { create } from "zustand";

import { serverBase } from "@/api/server-base";
import type { Ask } from "@/orchestration/ask-model";
import { useAskStackStore } from "@/orchestration/ask-stack-store";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useThreadsStore, type ThreadsState } from "@/stores/threads";
import { limitPauseAsk } from "@/thread/request-model";

/**
 * How long a card that comes into place takes no click: after an answer, a step, a later arrival
 * into an empty dock, and the Always confirm. A second click meant for the card before lands on
 * nothing.
 */
export const ARM_MS = 500;

/** Past this many lines, a command is clamped, its line count shown, the rest one click away. */
export const CLAMP_LINES = 4;

const RECEIPTS_KEPT = 6;

const VERSION = "\u241e";

const fingerprint = (request: PendingRequest): string => {
  const text = JSON.stringify(request);
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) {
    hash ^= text.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
};

/**
 * The dock's key for an approval: its ask's key (the request ids) and each request as it is shown
 * now (its `shown` key and what it says). A request the agent puts up again under its id, or one
 * that says something else, is a new card: the one in front goes stale, and nothing armed or
 * confirmed for the old one carries over.
 */
export const dockKeyOf = (item: NeedsYouItem): string => {
  const entries = item.ask?.group?.entries ?? [];
  if (entries.length === 0) return item.key;
  const versions = entries.map(
    (entry) => `${entry.request.shown ?? ""}.${fingerprint(entry.request)}`,
  );
  return `${item.key}${VERSION}${versions.join(",")}`;
};

/** The ask's key a dock key was made from, as the Inbox and a drop name it. */
export const askKeyOf = (key: string): string => key.split(VERSION)[0] ?? key;

/** The approvals as the dock keys them. */
export const asDockItems = (items: readonly NeedsYouItem[]): NeedsYouItem[] =>
  items.map((item) => ({ ...item, key: dockKeyOf(item) }));

/** An answer given in the dock, as a quiet line in the exchange. */
export interface DockReceipt {
  /** The ask's key, and when it was answered: unique. */
  readonly key: string;
  /** The card it answered. */
  readonly askKey: string;
  /** The requests it answered, which a failed one's Show finds again among those waiting. */
  readonly ids: readonly string[];
  /** The held answer's key while it can still be taken back; none for an answer sent at once. */
  readonly held?: string | undefined;
  /** The thread the companion was talking to: its exchange is the one that shows this. */
  readonly chat?: ThreadId | undefined;
  /**
   * What became of it, kept on the receipt so it never reads better later: held (and Undo-able),
   * sending, sent, failed, or taken back.
   */
  readonly state: ReceiptState;
  /** The requests a failed send left unanswered, when only some of its group failed. */
  readonly notSent?: readonly string[] | undefined;
  /** The chat thread's `createdAt` when it was answered: a thread made again starts without it. */
  readonly life?: number | undefined;
  /** "Allowed once", "Denied", "Always allowed", "Paused", "Kept going". */
  readonly label: string;
  /** What it answered: the command, path or URL, or the rule an Always kept. */
  readonly subject: string;
  readonly decision: "allow" | "deny" | "always";
  /** Epoch ms. */
  readonly at: number;
}

type AskStack = ReturnType<typeof useAskStackStore.getState>;

export type ReceiptState = "held" | "sending" | "sent" | "failed" | "undone";

/**
 * The verb a card was last answered with, which Retry repeats on that card alone: the same version
 * of the same requests, never one put up again since or a group that changed.
 */
export interface SentVerb {
  readonly label: string;
  readonly decision: "allow" | "deny" | undefined;
  readonly ids: readonly string[];
}

interface DockState {
  readonly account: string;
  readonly order: readonly string[];
  readonly front: string | undefined;
  readonly seen: Readonly<Record<string, NeedsYouItem>>;
  readonly sentVerb: Readonly<Record<string, SentVerb>>;
  readonly receipts: readonly DockReceipt[];
  readonly focusIntent: FocusIntent | undefined;
  readonly answered: Readonly<Record<string, true>>;
  readonly lives: Readonly<Record<string, number>>;
}

const fresh = (account: string): DockState => ({
  account,
  order: [],
  front: undefined,
  seen: {},
  sentVerb: {},
  receipts: [],
  answered: {},
  lives: {},
  focusIntent: undefined,
});

/** Focus on the card's question, or on the stepper's arrow that was pressed. */
export type FocusIntent = "title" | "prev" | "next";

/** Takes the focus the next card should place, once. */
export const takeFocusIntent = (): FocusIntent | undefined => {
  const intent = useDock.getState().focusIntent;
  if (intent !== undefined) useDock.setState({ focusIntent: undefined });
  return intent;
};

/** The dock's state, in memory only: keys, the order they came in, and the receipts. */
export const useDock = create<DockState>()(() => fresh(serverBase()));

const own = (state: DockState): DockState =>
  state.account === serverBase() ? state : fresh(serverBase());

/**
 * The order after `items` arrived: keys already in it keep their place while they wait (and the
 * front's even once it is gone), new ones join the end, oldest first, except one whose send failed,
 * which comes next after the front so it is met first.
 */
export const dockOrder = (
  before: readonly string[],
  items: readonly NeedsYouItem[],
  front: string | undefined,
  failed: ReadonlySet<string> = new Set(),
): string[] => {
  const live = new Set(items.map((item) => item.key));
  const kept = before.filter((key) => live.has(key) || key === front);
  const known = new Set(kept);
  const arrived = items
    .filter((item) => !known.has(item.key))
    .toSorted((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const retry = arrived.filter((item) => failed.has(item.key)).map((item) => item.key);
  const rest = arrived.filter((item) => !failed.has(item.key)).map((item) => item.key);
  const at = front === undefined ? -1 : kept.indexOf(front);
  return [...kept.slice(0, at + 1), ...retry, ...kept.slice(at + 1), ...rest];
};

/** Takes in the approvals waiting now. A card in front stays there; an empty dock takes the first. */
export const syncDock = (all: readonly NeedsYouItem[], failed: ReadonlySet<string>): void =>
  useDock.setState((before) => {
    const pinned = own(before);
    const s =
      pinned.front === undefined || pinned.front.includes(VERSION)
        ? pinned
        : {
            ...pinned,
            front: all.find((item) => askKeyOf(item.key) === pinned.front)?.key ?? pinned.front,
          };
    const items = all.filter((item) => s.answered[item.key] === undefined);
    const answered = Object.fromEntries(
      all.flatMap((item) =>
        s.answered[item.key] === undefined ? [] : [[item.key, true as const]],
      ),
    );
    const order = dockOrder(s.order, items, s.front, failed);
    const byKey = new Map(items.map((item) => [item.key, item]));
    const seen = Object.fromEntries(
      order.flatMap((key) => {
        const item = byKey.get(key) ?? s.seen[key];
        return item === undefined ? [] : [[key, item] as const];
      }),
    );
    const front = s.front ?? order.find((key) => byKey.has(key));
    const byId = useThreadsStore.getState().byId;
    const lives = Object.fromEntries(
      order.flatMap((key) => {
        const known = s.lives[key];
        const threadId = (byKey.get(key) ?? s.seen[key])?.threadId;
        const life =
          known ?? (threadId === undefined ? undefined : byId[threadId]?.thread.createdAt);
        return life === undefined ? [] : [[key, life] as const];
      }),
    );
    const same =
      front === s.front &&
      order.length === s.order.length &&
      order.every((key, index) => key === s.order[index]) &&
      Object.keys(seen).every((key) => seen[key] === s.seen[key]) &&
      Object.keys(answered).length === Object.keys(s.answered).length &&
      Object.keys(lives).length === Object.keys(s.lives).length;
    if (same && s === before) return before;
    return {
      ...s,
      answered,
      order,
      seen,
      front,
      lives,
    };
  });

/** The next card once `key` leaves: the one after it, else the one before, among those waiting. */
export const nextAfter = (
  order: readonly string[],
  key: string,
  live: ReadonlySet<string>,
): string | undefined => {
  const at = order.indexOf(key);
  const after = order.slice(at + 1).find((each) => live.has(each));
  return after ?? order.slice(0, Math.max(at, 0)).findLast((each) => live.has(each));
};

/**
 * Puts `key` in front, as a step or an opened drop does; its card arms as it comes into place. A
 * drop names the ask's key alone: the dock takes the version waiting now.
 */
export const bringToFront = (key: string | undefined): void =>
  useDock.setState((before) => {
    const s = own(before);
    const versioned =
      key === undefined || key.includes(VERSION)
        ? key
        : (s.order.findLast((each) => askKeyOf(each) === key) ?? key);
    return { ...s, front: versioned };
  });

/**
 * `key` was answered here with `verb`: its receipt joins the exchange and the next waiting card
 * moves into place, arming. `live` is what still waits, without it.
 */
export const answeredInDock = (
  key: string,
  live: ReadonlySet<string>,
  receipt: Omit<DockReceipt, "key" | "askKey" | "at">,
  verb: SentVerb,
): void =>
  useDock.setState((before) => {
    const s = own(before);
    const at = Date.now();
    const rest = new Set(
      [...live].filter((each) => each !== key && s.answered[each] === undefined),
    );
    return {
      ...s,
      front: s.front === key || s.front === undefined ? nextAfter(s.order, key, rest) : s.front,
      order: s.order.filter((each) => each !== key),
      answered: { ...s.answered, [key]: true },
      sentVerb: { ...s.sentVerb, [key]: verb },
      receipts: [...s.receipts, { ...receipt, key: `${key}@${at}`, askKey: key, at }].slice(
        -RECEIPTS_KEPT,
      ),
    };
  });

/** Puts a card that no longer waits away: the next waiting one comes into place. */
export const dismissFront = (live: ReadonlySet<string>): void =>
  useDock.setState((before) => {
    const s = own(before);
    if (s.front === undefined) return s;
    return {
      ...s,
      front: nextAfter(s.order, s.front, live),
      order: s.order.filter((each) => each !== s.front),
    };
  });

/** The receipts of this account's answers given while talking to `chat`. */
export const useDockReceipts = (chat: ThreadId): readonly DockReceipt[] => {
  const all = useDock((s) => (s.account === serverBase() ? s.receipts : NO_RECEIPTS));
  return all.some((receipt) => receipt.chat !== chat) ? all.filter((r) => r.chat === chat) : all;
};

const NO_RECEIPTS: readonly DockReceipt[] = [];

/** Puts the requests a failed receipt answered back in front, under whatever card holds them now. */
export const showReceipt = (receipt: DockReceipt): void =>
  useDock.setState((before) => {
    const s = own(before);
    const key = s.order.findLast((each) =>
      (s.seen[each]?.ids ?? []).some((id) => receipt.ids.includes(id)),
    );
    return key === undefined ? s : { ...s, front: key };
  });

/** Takes back a held answer from its receipt: the card comes back as it was. */
export const undoReceipt = (receipt: DockReceipt): void => {
  if (receipt.held === undefined || receipt.state !== "held") return;
  useAskStackStore.getState().undo(receipt.held);
};

const overlaps = (ids: readonly string[], record: Readonly<Record<string, unknown>>) =>
  ids.some((id) => record[id] !== undefined);

/**
 * A receipt's next state from the held, sent and failed answers: held until its hold ends; then
 * sending if it went, taken back if it didn't; then failed or sent. Failed, sent and taken back
 * stay as they are, whatever is answered after.
 */
export const receiptStateOf = (
  receipt: Pick<DockReceipt, "state" | "held" | "ids">,
  stack: Pick<AskStack, "held" | "sent" | "problems">,
): ReceiptState => {
  if (receipt.state === "held") {
    if (stack.held.some((each) => each.key === receipt.held)) return "held";
    if (overlaps(receipt.ids, stack.sent)) return "sending";
    return overlaps(receipt.ids, stack.problems) ? "failed" : "undone";
  }
  if (receipt.state === "sending") {
    if (overlaps(receipt.ids, stack.problems)) return "failed";
    return overlaps(receipt.ids, stack.sent) ? "sending" : "sent";
  }
  return receipt.state;
};

useAskStackStore.subscribe((stack) =>
  useDock.setState((s) => {
    if (!s.receipts.some((r) => r.state === "held" || r.state === "sending")) return s;
    const receipts = s.receipts.map((receipt) => {
      const state = receiptStateOf(receipt, stack);
      if (state === receipt.state) return receipt;
      const notSent = receipt.ids.filter((id) => stack.problems[id] !== undefined);
      return state === "failed" ? { ...receipt, state, notSent } : { ...receipt, state };
    });
    return receipts.every((receipt, at) => receipt === s.receipts[at]) ? s : { ...s, receipts };
  }),
);

/**
 * Drops what belongs to threads this window no longer has: cards from a thread that is gone, and
 * receipts from a conversation that is gone. A new sign-in at the same address brings its own list
 * of threads, so nothing of the one before stays on show.
 */
export const pruneDock = (threads: Pick<ThreadsState, "ready" | "byId">): void =>
  useDock.setState((before) => {
    const s = own(before);
    if (!threads.ready) return s;
    const here = (threadId: ThreadId | undefined, life?: number) => {
      if (threadId === undefined) return true;
      const thread = threads.byId[threadId]?.thread;
      return thread !== undefined && (life === undefined || thread.createdAt === life);
    };
    const order = s.order.filter((key) => here(s.seen[key]?.threadId, s.lives[key]));
    const receipts = s.receipts.filter((receipt) => here(receipt.chat, receipt.life));
    const waiting = new Set<string>(
      Object.values(threads.byId).flatMap((each) => (each?.pendingRequests ?? []).map((r) => r.id)),
    );
    const verbs = Object.entries(s.sentVerb).filter(([, verb]) =>
      verb.ids.some((id) => waiting.has(id)),
    );
    if (
      order.length === s.order.length &&
      receipts.length === s.receipts.length &&
      verbs.length === Object.keys(s.sentVerb).length
    )
      return s;
    const kept = new Set(order);
    return {
      ...s,
      sentVerb: Object.fromEntries(verbs),
      order,
      lives: Object.fromEntries(Object.entries(s.lives).filter(([key]) => kept.has(key))),
      seen: Object.fromEntries(Object.entries(s.seen).filter(([key]) => kept.has(key))),
      front: s.front !== undefined && kept.has(s.front) ? s.front : undefined,
      receipts,
    };
  });

useThreadsStore.subscribe((now, before) => {
  if (now.byId !== before.byId || now.ready !== before.ready) pruneDock(now);
});

/**
 * What a card in front that no longer waits here says. `pending` says whether its thread still
 * holds the request: then it only left this view (another workspace, or put off for later), and
 * still waits in Gram.
 */
export const goneWhy = (
  item: NeedsYouItem,
  live: readonly NeedsYouItem[],
  status: ThreadStatus | undefined,
  pending: boolean,
): string => {
  const changed = live.find((each) => each.ids.some((id) => item.ids.includes(id)));
  if (changed !== undefined)
    return "No longer waiting: it changed while it waited. Its new version is in the list.";
  if (pending) return "Not in this view any more. It still waits in Gram.";
  if (status === undefined || STOPPED.has(status))
    return `No longer waiting: ${item.where} stopped.`;
  return "No longer waiting: it was answered or withdrawn elsewhere.";
};

const STOPPED: ReadonlySet<ThreadStatus> = new Set(["cold", "error", "ended"]);

const requestOf = (ask: Ask | undefined) => {
  const request = ask?.group?.entries[0]?.request;
  return request?.kind === "approval" ? request : undefined;
};

/**
 * The card's question: the request's own words (a Gram tool's title, the agent's description of a
 * command), else what `askOf` leads with, else "Run this command?", the sheet's words.
 */
export const dockTitle = (item: NeedsYouItem): string => {
  const ask = item.ask;
  const request = requestOf(ask);
  if (ask === undefined || request === undefined) return item.title;
  if (limitPauseAsk(request) !== undefined || ask.options.every((o) => o.action.kind === "open")) {
    return ask.lead;
  }
  if (request.title !== undefined && request.title.trim() !== "") return request.title.trim();
  const described = request.input["description"];
  if (typeof described === "string" && described.trim() !== "") return asQuestion(described);
  if (ask.command === undefined) return asQuestion(ask.lead);
  return typeof request.input["command"] === "string"
    ? "Run this command?"
    : `Allow ${request.displayName}?`;
};

const asQuestion = (words: string): string => {
  const trimmed = words.trim().replace(/[.:;,]+$/u, "");
  return /[?!]$/u.test(trimmed) ? trimmed : `${trimmed}?`;
};

/** A command's line count, and whether the card clamps it. */
export const clampOf = (command: string): { readonly lines: number; readonly clamped: boolean } => {
  const lines = command.split("\n").length;
  return { lines, clamped: lines > CLAMP_LINES };
};

/** "2 approvals waiting", for the polite announcement. */
export const waitingWords = (count: number): string =>
  count === 1 ? "1 approval waiting" : `${count} approvals waiting`;
