import type { ThreadId, ThreadStatus } from "@gram/contracts";

import { RECONNECT_WAIT_MS, whenReconnected } from "@/api/connection";
import { errorMessage, isKept, isThreadNotFound, tagOf } from "@/api/errors";
import { pagePerson } from "@/api/page-person";
import { serverBase } from "@/api/server-base";
import type { Api } from "@/api/types";
import { hostedSiteWord, type HostedSiteWord } from "@/desktop/hosted-site-grant";
import { sleep } from "@/lib/sleep";
import { useDraftStore } from "@/stores/drafts";
import { feedLoaded, feedMessages } from "@/stores/feeds";
import { isOwn, type Outgoing, outgoing, outgoingTo, useOutgoingStore } from "@/stores/outgoing";
import { useThreadsStore } from "@/stores/threads";

import { threadAttachmentDraft } from "./attachment-draft";

/**
 * How long a thread's messages wait for a dropped connection, from the first of them. As long as
 * every other command waits: a restart of the server or a change of network fits in it, and what
 * was written is still what the person means. Past it nothing is sent unless they ask again.
 */
export const OFFLINE_LIMIT_MS = RECONNECT_WAIT_MS;

/** How a send came out. A message that failed stays in the conversation and says so itself. */
export type Sent =
  | { readonly state: "taken"; readonly queued: boolean; readonly said?: string }
  | { readonly state: "failed" | "unknown" };

/** What only this page can put back in the prompt box: its previews and the notes beside them. */
export interface Held {
  /** Puts them back; `false` when the box they came from is gone. */
  readonly restore: () => boolean;
  readonly release: () => void;
}

export const NOT_CONNECTED = "no connection to the server";
export const CLOSED = "the thread was closed";
const NOT_ARRIVED = "it didn't reach the server";
const ONE_BEFORE = "the message before it wasn't sent";
const HALFWAY = "the server stopped before it said whether it took it";
const FOREVER_MS = 2_147_483_647;
const ASK_AGAIN_MS = 1_000;
const ASK_MOST = 20;
const SHOWN_WITHIN_MS = 3_000;

const BUSY: ReadonlySet<ThreadStatus> = new Set([
  "starting",
  "running",
  "needsApproval",
  "needsInput",
]);

const held = new Map<string, Held>();
const words = new Map<string, Promise<HostedSiteWord>>();
const answers = new Map<string, (sent: Sent) => void>();
const calledOut = new Set<string>();
const refusals = new Map<string, string>();
const neverAgain = new Set<string>();
const refusedOutright = new Set<string>();
const unheard = new Map<string, number>();
const lines = new Map<ThreadId, { api: Api; wake: AbortController }>();

const store = () => useOutgoingStore.getState();

const settled = (id: string, sent: Sent) => {
  answers.get(id)?.(sent);
  answers.delete(id);
  words.delete(id);
  calledOut.delete(id);
  refusals.delete(id);
  neverAgain.delete(id);
  refusedOutright.delete(id);
  unheard.delete(id);
};

/** Forgets a message whose copy the server shows, that went back to the box, or was let go. */
export const forgetOutgoing = (id: string) => {
  const threadId = outgoing(id)?.threadId;
  settled(id, { state: "failed" });
  store().drop(id);
  held.get(id)?.release();
  held.delete(id);
  if (threadId !== undefined) lines.get(threadId)?.wake.abort();
};

const failed = (id: string, why: string, change: Partial<Outgoing> = {}) => {
  store().patch(id, { state: "failed", why, ...change });
  settled(id, { state: "failed" });
};

const unknown = (id: string, why?: string, spent = false) => {
  store().patch(id, { state: "unknown", why, spent });
  settled(id, { state: "unknown" });
};

const inLine = (threadId: ThreadId) =>
  outgoingTo(store().all, threadId).filter(
    ({ id, state }) => (state === "sending" || state === "checking") && !calledOut.has(id),
  );
const notLeft = (threadId: ThreadId) => inLine(threadId).filter(({ attempted }) => !attempted);

const giveUpTogether = (threadId: ThreadId, why: string) => {
  const waiting = notLeft(threadId);
  const batch =
    outgoingTo(store().all, threadId).find(
      (entry) => entry.state === "failed" && entry.why === why && entry.batch !== undefined,
    )?.batch ?? crypto.randomUUID();
  for (const { id } of waiting) failed(id, why, { batch });
};

const holdBackBehind = ({ id, threadId }: Outgoing) => {
  const batch = outgoing(id)?.batch ?? crypto.randomUUID();
  store().patch(id, { batch });
  for (const behind of inLine(threadId)) {
    if (behind.id === id) continue;
    if (behind.attempted === true) {
      neverAgain.add(behind.id);
      store().patch(behind.id, { batch });
    } else failed(behind.id, ONE_BEFORE, { batch });
  }
};

useThreadsStore.subscribe((now, before) => {
  if (now.byId === before.byId || store().all.length === 0) return;
  for (const { id, threadId, state } of store().all) {
    const was = before.byId[threadId]?.thread;
    if (was === undefined || now.byId[threadId]?.thread.createdAt === was.createdAt) continue;
    if (state === "taken") forgetOutgoing(id);
    else giveUpTogether(threadId, CLOSED);
  }
  sayWhatClosedThreadsKeep();
});

const isStuck = ({ state }: Outgoing) => state === "failed" || state === "unknown";

const told = new Set<string>();
const sayWhatClosedThreadsKeep = () => {
  const { byId, ready, applyEvent } = useThreadsStore.getState();
  if (!ready) return;
  const left = store().all.filter(
    (entry) =>
      isStuck(entry) && isOwn(entry) && byId[entry.threadId] === undefined && !told.has(entry.id),
  );
  for (const { id } of left) told.add(id);
  for (const threadId of new Set(left.map((entry) => entry.threadId)))
    applyEvent({
      type: "notify",
      kind: "error",
      threadId,
      title: "A message wasn't sent: its thread was closed",
      body: "Your words are kept. Open it to copy them.",
    });
};

const placeOf = (threadId: ThreadId, how: Outgoing["how"]): Outgoing["place"] => {
  if (how !== "send") return "conversation";
  const summary = useThreadsStore.getState().byId[threadId];
  return summary !== undefined &&
    (BUSY.has(summary.status) ||
      summary.thread.awaitingMachine !== undefined ||
      summary.queue.length > 0 ||
      outgoingTo(store().all, threadId).some(({ state }) => state === "sending"))
    ? "queue"
    : "conversation";
};

const call = async (api: Api, entry: Outgoing, word: HostedSiteWord): Promise<boolean> => {
  const { id, threadId, input, how } = entry;
  const options = {
    ...word,
    clientMessageId: id,
    once: true,
    arrivesAs: (as: string | undefined) =>
      store().patch(id, as === undefined ? { keyless: true } : { arrivesAs: as }),
  };
  if (how === "send") return (await api.send(threadId, input, options)).queued;
  await api.steer(threadId, input, how === "interrupt" ? { ...options, interrupt: true } : options);
  return false;
};

const letGoUnshown = async (api: Api, id: string): Promise<void> => {
  do {
    await sleep(SHOWN_WITHIN_MS);
    if (outgoing(id)?.state !== "taken") return;
  } while (api.connection.get().status !== "open");
  forgetOutgoing(id);
};

const knowsItsCopy = (api: Api, id: string) =>
  api.served.serves("thread.messageStatus") && outgoing(id)?.keyless !== true;

const taken = (api: Api, id: string, queued: boolean, said?: string) => {
  if (outgoing(id) === undefined) return;
  settled(id, { state: "taken", queued, ...(said === undefined ? {} : { said }) });
  store().patch(id, { state: "taken", why: undefined });
  if (knowsItsCopy(api, id)) void letGoUnshown(api, id);
  else forgetOutgoing(id);
};

const lostOnTheWay = (error: unknown) => tagOf(error) === "RpcClientError";
const saidByServer = (error: unknown) => tagOf(error) !== undefined && !lostOnTheWay(error);
const isFirst = ({ id, threadId }: Outgoing) => inLine(threadId)[0]?.id === id;

const callOut = (api: Api, entry: Outgoing, word: HostedSiteWord) => {
  const { id, threadId } = entry;
  calledOut.add(id);
  store().patch(id, { state: "sending", attempted: true });
  void call(api, entry, word)
    .then(
      (queued) => taken(api, id, queued),
      (error: unknown) => {
        calledOut.delete(id);
        if (outgoing(id) === undefined) return;
        if (isKept(error)) return taken(api, id, false, errorMessage(error));
        if (lostOnTheWay(error)) return;
        refusals.set(id, errorMessage(error));
        neverAgain.add(id);
        if (saidByServer(error)) refusedOutright.add(id);
      },
    )
    .finally(() => void moveOn(api, threadId));
};

const send = async (api: Api, { id }: Outgoing) => {
  const word = await (words.get(id) ?? Promise.resolve({}));
  const entry = outgoing(id);
  if (entry === undefined || entry.state !== "sending" || away(api) || !isFirst(entry)) return;
  if (entry.edit !== undefined) {
    try {
      await api.rewind(entry.threadId, entry.edit.messageId, entry.edit.files);
    } catch (error) {
      if (outgoing(id)?.state !== "sending") return;
      failed(id, errorMessage(error));
      return holdBackBehind(entry);
    }
    store().patch(id, { edit: undefined });
    if (outgoing(id)?.state !== "sending" || !isFirst(entry)) return;
  }
  callOut(api, entry, word);
};

const isLate = ({ at }: Outgoing) => Date.now() > at + OFFLINE_LIMIT_MS;

const notSentAfterAll = (entry: Outgoing, spent: boolean, why = NOT_ARRIVED) => {
  failed(entry.id, refusals.get(entry.id) ?? why, { spent });
  holdBackBehind(entry);
};

const triedBefore = (id: string) => {
  const times = unheard.get(id) ?? 0;
  unheard.set(id, times + 1);
  return times;
};

const repeat = async (api: Api, { id }: Outgoing) => {
  if (triedBefore(id) > 0) await sleep(ASK_AGAIN_MS);
  const word = await (words.get(id) ?? Promise.resolve({}));
  const entry = outgoing(id);
  if (entry === undefined || away(api) || !isFirst(entry) || isLate(entry)) return;
  callOut(api, entry, word);
};

const askAbout = async (api: Api, entry: Outgoing): Promise<void> => {
  const { id, threadId } = entry;
  const mayGo = words.has(id) && !neverAgain.has(id) && !isLate(entry);
  if (!knowsItsCopy(api, id)) {
    if (mayGo) return repeat(api, entry);
    if (refusedOutright.has(id)) return notSentAfterAll(entry, true);
    unknown(id, refusals.get(id));
    return holdBackBehind(entry);
  }
  try {
    const { state, message } = await api.messageStatus(threadId, entry.arrivesAs ?? id);
    if (outgoing(id) === undefined) return;
    switch (state) {
      case "none":
        return mayGo ? repeat(api, entry) : notSentAfterAll(entry, false);
      case "taken":
        return taken(api, id, false);
      case "refused":
        return notSentAfterAll(entry, true, message ?? "the server refused it");
      case "unfinished":
        unknown(id, HALFWAY, true);
        return holdBackBehind(entry);
      case "underWay":
        store().patch(id, { state: "sending" });
        return sleep(ASK_AGAIN_MS);
    }
  } catch (error) {
    if (isThreadNotFound(error)) {
      if (refusedOutright.has(id)) failed(id, CLOSED, { spent: true });
      else unknown(id, CLOSED, true);
      holdBackBehind(entry);
      return sayWhatClosedThreadsKeep();
    }
    if (triedBefore(id) < ASK_MOST) return sleep(ASK_AGAIN_MS);
    unknown(id, refusals.get(id));
    holdBackBehind(entry);
  }
};

const away = (api: Api) => {
  const { status } = api.connection.get();
  return status === "reconnecting" || status === "expired";
};

const waitForConnection = async (api: Api, threadId: ThreadId, wake: AbortSignal) => {
  for (const { id, attempted } of inLine(threadId))
    if (attempted === true) store().patch(id, { state: "checking" });
  if (api.connection.get().status === "expired") {
    giveUpTogether(threadId, NOT_CONNECTED);
    for (const { id } of inLine(threadId)) unknown(id, NOT_CONNECTED);
    return;
  }
  const [first] = notLeft(threadId);
  if (first === undefined) {
    await whenReconnected(api.connection, FOREVER_MS, wake);
    return;
  }
  const gaveUpAlready = outgoingTo(store().all, threadId).some(
    ({ state, why }) => state === "failed" && why === NOT_CONNECTED,
  );
  const left = gaveUpAlready ? 0 : first.at + OFFLINE_LIMIT_MS - Date.now();
  const back = left > 0 && (await whenReconnected(api.connection, left, wake));
  if (!back && !wake.aborted) giveUpTogether(threadId, NOT_CONNECTED);
};

const moveOn = async (through: Api, threadId: ThreadId): Promise<void> => {
  const under = lines.get(threadId);
  if (under !== undefined) {
    under.api = through;
    return under.wake.abort();
  }
  const line = { api: through, wake: new AbortController() };
  lines.set(threadId, line);
  try {
    for (;;) {
      const [first] = inLine(threadId);
      if (first === undefined) return;
      line.wake = new AbortController();
      const { api, wake } = line;
      const [oldest] = notLeft(threadId);
      if (away(api)) await waitForConnection(api, threadId, wake.signal);
      else if (oldest !== undefined && isLate(oldest)) giveUpTogether(threadId, NOT_CONNECTED);
      else if (first.attempted === true) await askAbout(api, first);
      else await send(api, first);
    }
  } finally {
    lines.delete(threadId);
  }
};

const enter = (entry: Outgoing, word: Promise<HostedSiteWord>): Promise<Sent> => {
  const { promise, resolve } = Promise.withResolvers<Sent>();
  answers.set(entry.id, resolve);
  words.set(entry.id, word);
  store().add(entry);
  return promise;
};

/**
 * Sends a message, which stands in the conversation or the queue from now on: until the server's
 * copy with the same id takes its place, or saying what went wrong. A thread's messages leave in
 * the order they were sent, wait for a dropped connection together and give up together; when one
 * isn't sent, none behind it goes by itself. It goes on when its thread is left.
 */
export const sendOut = (
  api: Api,
  message: Pick<Outgoing, "threadId" | "input" | "typed" | "how" | "edit">,
  word: Promise<HostedSiteWord>,
  keeps: Held,
): Promise<Sent> => {
  const id = crypto.randomUUID();
  held.set(id, keeps);
  for (const { id: back, state } of outgoingTo(store().all, message.threadId))
    if (state === "returned") forgetOutgoing(back);
  const place = placeOf(message.threadId, message.how);
  const entry: Outgoing = {
    ...message,
    id,
    base: serverBase(),
    person: pagePerson(),
    place,
    at: Date.now(),
    state: "sending",
  };
  const sent = enter(entry, word);
  void moveOn(api, message.threadId);
  return sent;
};

/**
 * Sends one that failed again, now, as the last message, and with it those that stayed behind for
 * the same reason, in the order they were written. Each keeps its id while the server never
 * answered for it, so one that arrived after all isn't sent twice.
 */
export const sendAgain = (api: Api, id: string): Promise<Sent> => {
  const asked = outgoing(id);
  if (asked === undefined || !isStuck(asked)) return Promise.resolve({ state: "failed" });
  const { threadId, batch } = asked;
  const together = outgoingTo(store().all, threadId).filter(
    (entry) => entry.id === id || (batch !== undefined && entry.batch === batch && isStuck(entry)),
  );
  const status = useThreadsStore.getState().byId[threadId]?.status;
  const busy = status !== undefined && BUSY.has(status);
  const word = hostedSiteWord(threadId, api);
  let mine: Promise<Sent> = Promise.resolve({ state: "failed" });
  for (const entry of together) store().drop(entry.id);
  for (const entry of together) {
    const next = entry.spent === true ? crypto.randomUUID() : entry.id;
    const how = entry.state === "failed" && !busy ? "send" : entry.how;
    const keeps = held.get(entry.id);
    if (keeps !== undefined && next !== entry.id) {
      held.delete(entry.id);
      held.set(next, keeps);
    }
    const sent = enter(
      {
        ...entry,
        id: next,
        how,
        place: placeOf(threadId, how),
        at: Date.now(),
        state: "sending",
        why: undefined,
        spent: undefined,
        batch: undefined,
        arrivesAs: undefined,
        attempted: entry.spent === true ? undefined : entry.attempted,
      },
      word,
    );
    if (entry.id === id) mine = sent;
  }
  void moveOn(api, threadId);
  return mine;
};

/**
 * Puts one that failed back in the thread's prompt box, ahead of what was typed there since. One
 * that may still arrive is remembered until the box is sent, so the page can say if it does.
 */
export const takeBack = (id: string): void => {
  const entry = outgoing(id);
  if (entry === undefined || !isStuck(entry)) return;
  const { threadId, input, typed, edit } = entry;
  const whole = held.get(id)?.restore() === true;
  if (!whole) threadAttachmentDraft(threadId).adopt(input.attachments ?? []);
  const drafts = useDraftStore.getState();
  const since = (drafts.text[threadId] ?? "").trim();
  const text = [whole ? typed : input.text, since].filter(Boolean).join("\n\n");
  const gone =
    edit !== undefined &&
    feedLoaded(threadId) &&
    !feedMessages(threadId).some((message) => message.id === edit.messageId);
  if (edit !== undefined && !gone) drafts.startEdit(threadId, text, edit);
  else drafts.setText(threadId, text);
  const mayStillArrive = entry.attempted === true && !(entry.state === "failed" && entry.spent);
  if (!mayStillArrive) return forgetOutgoing(id);
  held.get(id)?.release();
  held.delete(id);
  store().patch(id, { state: "returned", batch: undefined });
};

/**
 * Settles what a reload cut off, each by its id. One that never left, or that the server never
 * had, says that it wasn't sent, and waits to be sent again: whoever reads the page now may not be
 * who wrote it.
 */
export const resumeOutgoing = (api: Api): void => {
  const threads = new Map<ThreadId, string>();
  for (const entry of store().all) {
    const { id, threadId, state, attempted } = entry;
    if (state !== "checking" || !isOwn(entry) || answers.has(id)) continue;
    const batch = threads.get(threadId) ?? crypto.randomUUID();
    threads.set(threadId, batch);
    if (attempted === true) store().patch(id, { batch });
    else failed(id, NOT_ARRIVED, { batch });
  }
  for (const threadId of threads.keys()) if (!lines.has(threadId)) void moveOn(api, threadId);
  sayWhatClosedThreadsKeep();
};
