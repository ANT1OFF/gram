// @vitest-environment happy-dom
import type { MessageStatus, SendResult, ThreadId } from "@gram/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createConnectionMonitor } from "@/api/connection";
import { setPagePerson } from "@/api/page-person";
import { createServed } from "@/api/served";
import { setServerBase } from "@/api/server-base";
import type { SendOptions } from "@/api/threads/types";
import type { Api } from "@/api/types";
import { useDraftStore } from "@/stores/drafts";
import { outgoingTo, useOutgoingStore } from "@/stores/outgoing";
import { useThreadsStore } from "@/stores/threads";

import {
  CLOSED,
  NOT_CONNECTED,
  OFFLINE_LIMIT_MS,
  resumeOutgoing,
  sendAgain,
  sendOut,
  takeBack,
} from "./outbox";
import { resetOutgoing } from "./outgoing-kit";

const T = "t-1" as ThreadId;
const LOST = Object.assign(new Error("the socket closed"), { _tag: "RpcClientError" });
const REFUSED = Object.assign(new Error("not now"), { _tag: "InvalidState" });

type Answer = (text: string, take: () => void) => Promise<SendResult>;
const takesIt: Answer = async (_text, take) => {
  take();
  return { queued: false };
};

/** A server that takes each message once, by its id, unless `answer` does something else first. */
const server = () => {
  const connection = createConnectionMonitor();
  const feed = Symbol("feed");
  connection.opened(feed);
  const served = createServed();
  const has: { id: string; text: string }[] = [];
  const calls: string[] = [];
  let answer = takesIt;
  const send = async (_thread: ThreadId, { text }: { text: string }, options?: SendOptions) => {
    calls.push(text);
    const id = options!.clientMessageId!;
    return answer(text, () => {
      if (!has.some((one) => one.id === id)) has.push({ id, text });
    });
  };
  const messageStatus = vi.fn(async (_thread: ThreadId, id: string): Promise<MessageStatus> => ({
    state: has.some((one) => one.id === id) ? "taken" : "none",
  }));
  const api = { connection, served, send, steer: send, messageStatus } as unknown as Api;
  return {
    api,
    calls,
    messageStatus,
    served,
    taken: () => has.map(({ text }) => text),
    answers: (next: Answer) => (answer = next),
    offline: () => connection.failed(feed, 1, Date.now() + 600_000),
    online: () => connection.opened(feed),
  };
};

const thread = (createdAt = 1) =>
  ({
    status: "idle",
    queue: [],
    thread: { id: T, createdAt, checkout: { path: "/work" } },
  }) as never;
const write = (api: Api, text: string, word: Promise<object> = Promise.resolve({})) =>
  sendOut(api, { threadId: T, input: { text }, typed: text, how: "send" }, word, {
    restore: () => false,
    release: () => {},
  });
const all = () => useOutgoingStore.getState().all;
const stands = () => all().map(({ typed, state, why }) => [typed, state, why]);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const idOf = (text: string) => all().find(({ typed }) => typed === text)!.id;

let s: ReturnType<typeof server>;
beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  useThreadsStore.setState({ byId: { [T]: thread() }, ready: true });
  s = server();
});
afterEach(async () => {
  setPagePerson(undefined);
  setServerBase(undefined);
  resetOutgoing();
  s.online();
  await pass(10_000);
  vi.useRealTimers();
  useThreadsStore.setState({ byId: {}, ready: false, notifications: [] });
  useDraftStore.setState({ text: {}, edits: {} });
});

it("sends what waited for a short drop, all of it, in order", async () => {
  s.offline();
  for (const text of ["one", "two", "three"]) void write(s.api, text);
  await pass(OFFLINE_LIMIT_MS - 1_000);
  expect(s.calls).toEqual([]);
  s.online();
  await pass(0);
  expect(s.taken()).toEqual(["one", "two", "three"]);
});

it("gives up on all of them together at the first one's limit, and sends none when it is back", async () => {
  s.offline();
  void write(s.api, "Stop the job");
  await pass(60_000);
  void write(s.api, "Then delete it");
  await pass(60_000 - 1);
  expect(stands().map(([, state]) => state)).toEqual(["sending", "sending"]);
  await pass(1);
  const given = [
    ["Stop the job", "failed", NOT_CONNECTED],
    ["Then delete it", "failed", NOT_CONNECTED],
  ];
  expect(stands()).toEqual(given);
  // One written now joins them: it doesn't go by itself when the connection is back.
  void write(s.api, "And tell me");
  await pass(0);
  expect(stands()).toEqual([...given, ["And tell me", "failed", NOT_CONNECTED]]);
  s.online();
  await pass(9 * 60_000);
  expect(s.calls).toEqual([]);
});

it("sends them all, in order, when one is tried again", async () => {
  s.offline();
  for (const text of ["one", "two", "three"]) void write(s.api, text);
  await pass(OFFLINE_LIMIT_MS);
  s.online();
  void sendAgain(s.api, idOf("two"));
  await pass(0);
  expect(s.taken()).toEqual(["one", "two", "three"]);
});

it("sends nothing by itself after the computer slept, whatever woke first", async () => {
  s.offline();
  void write(s.api, "Before the lid closed");
  await pass(0);
  // Timers stand still in sleep and the clock doesn't; the connection is back before they run.
  vi.setSystemTime(Date.now() + 60 * 60_000);
  s.online();
  await pass(0);
  expect(s.calls).toEqual([]);
  expect(stands()).toEqual([["Before the lid closed", "failed", NOT_CONNECTED]]);
});

it("sends those lost on the way again in order, once each, those the server has not at all", async () => {
  const cut = Promise.withResolvers<void>();
  s.answers(async (text, take) => {
    if (text === "two") take();
    await cut.promise;
    throw LOST;
  });
  for (const text of ["one", "two", "three"]) void write(s.api, text);
  await pass(0);
  expect(s.calls).toEqual(["one", "two", "three"]);
  s.offline();
  cut.resolve();
  await pass(1_000);
  s.answers(takesIt);
  s.calls.length = 0;
  s.online();
  await pass(5_000);
  expect(s.calls).toEqual(["one", "three"]);
  expect(s.taken().toSorted()).toEqual(["one", "three", "two"]);
});

it("asks about those lost on the way after a long time, and sends none of them", async () => {
  s.answers(async () => {
    s.offline();
    throw LOST;
  });
  void write(s.api, "one");
  await pass(0);
  void write(s.api, "two");
  await pass(OFFLINE_LIMIT_MS + 1_000);
  expect(stands()).toEqual([
    ["one", "checking", undefined],
    ["two", "failed", NOT_CONNECTED],
  ]);
  s.calls.length = 0;
  s.online();
  await pass(5_000);
  expect(s.messageStatus).toHaveBeenCalledTimes(1);
  expect(stands().map(([text, state]) => [text, state])).toEqual([
    ["one", "failed"],
    ["two", "failed"],
  ]);
  expect(s.calls).toEqual([]);
});

it("holds back what waits behind one that is refused", async () => {
  const word = Promise.withResolvers<object>();
  s.answers(async (text, take) => {
    if (text === "Stop the job") throw REFUSED;
    take();
    return { queued: false };
  });
  void write(s.api, "Stop the job");
  void write(s.api, "Then delete it", word.promise);
  await pass(0);
  word.resolve({});
  await pass(0);
  expect(s.taken()).toEqual([]);
  expect(stands()).toEqual([
    ["Stop the job", "failed", "not now"],
    ["Then delete it", "failed", "the message before it wasn't sent"],
  ]);
});

it("keeps the words when the thread closes, says so once, and has them there when it reopens", async () => {
  s.offline();
  void write(s.api, "Waiting words");
  void write(s.api, "And more");
  await pass(0);
  useThreadsStore.setState({ byId: {} });
  await pass(0);
  expect(stands()).toEqual([
    ["Waiting words", "failed", CLOSED],
    ["And more", "failed", CLOSED],
  ]);
  expect(useThreadsStore.getState().notifications).toMatchObject([{ kind: "error", threadId: T }]);
  s.online();
  await pass(OFFLINE_LIMIT_MS);
  expect(s.calls).toEqual([]);
  useThreadsStore.setState({ byId: { [T]: thread(2) } });
  void sendAgain(s.api, idOf("And more"));
  await pass(0);
  expect(s.taken()).toEqual(["Waiting words", "And more"]);
});

it("keeps a failed one too, over a reload, and says so again to whoever opens the page", async () => {
  s.answers(async () => {
    throw REFUSED;
  });
  void write(s.api, "Refused words");
  await pass(0);
  useThreadsStore.setState({ byId: {} });
  await pass(0);
  const kept = sessionStorage.getItem("gram.outgoing")!.replaceAll(idOf("Refused words"), "before");
  resetOutgoing();
  useThreadsStore.setState({ ready: false, notifications: [] });
  sessionStorage.setItem("gram.outgoing", kept);
  await useOutgoingStore.persist.rehydrate();
  resumeOutgoing(s.api);
  // Not before the list of threads is in: until then no thread is known to be closed.
  expect(useThreadsStore.getState().notifications).toEqual([]);
  useThreadsStore.setState({ byId: { other: thread() }, ready: true });
  expect(useThreadsStore.getState().notifications).toMatchObject([{ kind: "error", threadId: T }]);
  expect(stands()).toEqual([["Refused words", "failed", "not now"]]);
});

it("doesn't call one not sent whose thread closed before the server could say", async () => {
  s.answers(async () => {
    s.offline();
    throw LOST;
  });
  void write(s.api, "Perhaps");
  await pass(0);
  useThreadsStore.setState({ byId: {} });
  s.messageStatus.mockRejectedValue(Object.assign(new Error("gone"), { _tag: "ThreadNotFound" }));
  s.online();
  await pass(1_000);
  expect(stands()).toEqual([["Perhaps", "unknown", CLOSED]]);
});

it("says one wasn't sent to a thread that closed while the connection was down, nor any behind it", async () => {
  const gone = Object.assign(new Error("no such thread"), { _tag: "ThreadNotFound" });
  s.offline();
  void write(s.api, "one");
  void write(s.api, "two");
  await pass(0);
  s.answers(async () => {
    throw gone;
  });
  s.messageStatus.mockRejectedValue(gone);
  s.online();
  await pass(0);
  useThreadsStore.setState({ byId: {} });
  await pass(0);
  expect(stands().map(([text, state]) => [text, state])).toEqual([
    ["one", "failed"],
    ["two", "failed"],
  ]);
  expect(useThreadsStore.getState().notifications).toHaveLength(1);
});

it("says it may have arrived where no copy can be known by its id", async () => {
  s.api.send = async (_thread, _input, options) => {
    options?.arrivesAs?.(undefined);
    throw new Error("The app did not answer.");
  };
  void write(s.api, "To an older platform");
  await pass(0);
  expect(s.messageStatus).not.toHaveBeenCalled();
  expect(stands()).toEqual([["To an older platform", "unknown", "The app did not answer."]]);
});

it("lets go of one the server took that never shows here, also while the turn goes on", async () => {
  useThreadsStore.setState({
    byId: { [T]: { ...(thread() as object), status: "running" } as never },
  });
  void write(s.api, "Deleted elsewhere");
  await pass(0);
  expect(stands()).toEqual([["Deleted elsewhere", "taken", undefined]]);
  await pass(4_000);
  expect(all()).toEqual([]);
});

it("tries a message the connection keeps losing once a second, not without end", async () => {
  s.answers(async () => {
    throw LOST;
  });
  void write(s.api, "Again and again");
  await pass(10_000);
  expect(s.calls.length).toBeLessThan(13);
  await pass(OFFLINE_LIMIT_MS);
  expect(stands()[0]![1]).toBe("failed");
});

it("sends one pressed twice once", async () => {
  s.answers(async () => {
    throw REFUSED;
  });
  void write(s.api, "Twice pressed");
  await pass(0);
  s.answers(takesIt);
  s.calls.length = 0;
  const id = idOf("Twice pressed");
  const both = [sendAgain(s.api, id), sendAgain(s.api, id)];
  await pass(0);
  expect(await Promise.all(both)).toMatchObject([{ state: "taken" }, { state: "failed" }]);
  expect(s.calls).toEqual(["Twice pressed"]);
});

it("asks only about what a reload cut off, not about one it is sending", async () => {
  s.answers(() => new Promise(() => {}));
  void write(s.api, "Under way");
  await pass(0);
  resumeOutgoing(s.api);
  await pass(0);
  expect(stands()).toEqual([["Under way", "sending", undefined]]);
  expect(s.messageStatus).not.toHaveBeenCalled();
});

it("leaves one lost on the way to its own line when another view opens", async () => {
  s.answers(async () => {
    s.offline();
    throw LOST;
  });
  void write(s.api, "Lost on the way");
  await pass(0);
  const [before] = all();
  expect(before!.state).toBe("checking");
  resumeOutgoing(s.api);
  expect(all()).toEqual([before]);
});

it("leaves what another person's reload cut off as it is", () => {
  setPagePerson("ada");
  void write(s.api, "Ada's words");
  const [entry] = all();
  useOutgoingStore.getState().add({ ...entry!, id: "cut-off", state: "checking" });
  setPagePerson("grace");
  resumeOutgoing(s.api);
  expect(all().find(({ id }) => id === "cut-off")).toMatchObject({ state: "checking" });
});

it("sends one that turned out not to have arrived again under the id it had", async () => {
  s.answers(async () => {
    s.offline();
    throw LOST;
  });
  void write(s.api, "Never arrived");
  await pass(OFFLINE_LIMIT_MS + 1_000);
  s.online();
  await pass(1_000);
  const id = idOf("Never arrived");
  expect(stands()[0]![1]).toBe("failed");
  s.answers(takesIt);
  void sendAgain(s.api, id);
  await pass(0);
  expect(all().map((entry) => entry.id)).toEqual([id]);
  expect(s.taken()).toEqual(["Never arrived"]);
});

it.each([
  ["another person", () => setPagePerson("grace")],
  ["another workspace", () => setServerBase("/cells/other/")],
])(
  "keeps it from %s in the same tab: not shown, not asked about, not told, not sent",
  async (_who, change) => {
    setPagePerson("ada");
    s.offline();
    void write(s.api, "Ada's words");
    await pass(OFFLINE_LIMIT_MS);
    const id = idOf("Ada's words");
    change();
    resumeOutgoing(s.api);
    useThreadsStore.setState({ byId: { other: thread() } });
    s.online();
    void sendAgain(s.api, id);
    await pass(5_000);
    expect(outgoingTo(all(), T)).toEqual([]);
    expect(useThreadsStore.getState().notifications).toEqual([]);
    expect(s.calls).toEqual([]);
    expect(s.messageStatus).not.toHaveBeenCalled();
    setPagePerson("ada");
    setServerBase(undefined);
    expect(outgoingTo(all(), T)).toHaveLength(1);
  },
);

it("remembers one put back that may still arrive, until the box is sent", async () => {
  s.answers(async () => {
    throw LOST;
  });
  s.messageStatus.mockResolvedValue({ state: "unfinished" });
  void write(s.api, "Perhaps there");
  await pass(0);
  takeBack(idOf("Perhaps there"));
  expect(useDraftStore.getState().text[T]).toBe("Perhaps there");
  expect(stands().map(([, state]) => state)).toEqual(["returned"]);
  s.answers(takesIt);
  void write(s.api, "Perhaps there, edited");
  expect(all().map(({ typed }) => typed)).toEqual(["Perhaps there, edited"]);
});

it("forgets one put back that never left, or that the server refused", async () => {
  s.offline();
  void write(s.api, "Never left");
  await pass(OFFLINE_LIMIT_MS);
  takeBack(idOf("Never left"));
  s.online();
  s.answers(async () => {
    throw REFUSED;
  });
  s.messageStatus.mockResolvedValue({ state: "refused", message: "not now" });
  void write(s.api, "Refused");
  await pass(0);
  takeBack(idOf("Refused"));
  expect(all()).toEqual([]);
});

/** Two messages lost twice, the first sent again and the second waiting out the second before its turn. */
const secondWaits = async () => {
  const cuts: PromiseWithResolvers<void>[] = [];
  s.answers(async () => {
    const cut = Promise.withResolvers<void>();
    cuts.push(cut);
    await cut.promise;
    throw LOST;
  });
  const drop = () => {
    s.offline();
    for (const cut of cuts.splice(0)) cut.resolve();
  };
  void write(s.api, "Stop the job");
  void write(s.api, "Delete its files");
  await pass(0);
  drop();
  await pass(0);
  s.online();
  await pass(0);
  drop();
  await pass(0);
  s.online();
  await pass(1_000);
  expect(s.calls.at(-1)).toBe("Stop the job");
  s.calls.length = 0;
  return drop;
};

it("keeps the order when the link drops and returns in the second before one is sent again", async () => {
  const drop = await secondWaits();
  await pass(500);
  drop();
  await pass(0);
  s.answers(takesIt);
  s.online();
  await pass(5_000);
  expect(s.calls).toEqual(["Stop the job", "Delete its files"]);
  expect(s.taken()).toEqual(["Stop the job", "Delete its files"]);
});

it("sends none again when the computer slept in the second before", async () => {
  await secondWaits();
  vi.setSystemTime(Date.now() + 60 * 60_000);
  await pass(5_000);
  expect(s.calls).toEqual([]);
});

it("sends nothing after a reload for one the server is still taking, only asks until it has it", async () => {
  s.messageStatus
    .mockResolvedValueOnce({ state: "underWay" })
    .mockResolvedValueOnce({ state: "underWay" })
    .mockResolvedValueOnce({ state: "taken" });
  useOutgoingStore.getState().add({
    id: "cut-off",
    base: "/",
    threadId: T,
    input: { text: "Being taken" },
    typed: "Being taken",
    how: "steer",
    place: "conversation",
    at: Date.now(),
    state: "checking",
    attempted: true,
  });
  resumeOutgoing(s.api);
  await pass(2_000);
  expect(s.messageStatus).toHaveBeenCalledTimes(3);
  expect(s.calls).toEqual([]);
  expect(stands()).toEqual([["Being taken", "taken", undefined]]);
});
