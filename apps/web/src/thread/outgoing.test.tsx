// @vitest-environment happy-dom
import { DEFAULT_SETTINGS, type ThreadId, type UserInput } from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { RECONNECT_WAIT_MS } from "@/api/connection";
import { createMockApi, type MockApi } from "@/api/mock";
import { MOCK_SERVER_LACKS_KEY } from "@/api/mock-overrides";
import { sendOut } from "@/composer/outbox";
import { resetOutgoing } from "@/composer/outgoing-kit";
import { PUT_BACK_WORDS } from "@/composer/put-back-note";
import type { HostedSiteWord } from "@/desktop/hosted-site-grant";
import { renderInRouter } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";
import { useDraftStore } from "@/stores/drafts";
import { feedLoaded } from "@/stores/feeds";
import { useOutgoingStore } from "@/stores/outgoing";
import { useThreadsStore } from "@/stores/threads";

import { OUTGOING_WORDS } from "./outgoing-line";
import { ThreadView } from "./thread-view";

// A thread at rest with a conversation, and one whose turn is running.
const REST = "t-deps" as ThreadId;
const BUSY = "t-docs" as ThreadId;
let api: MockApi;
let abort: AbortController;
/** The mock server's own calls, under the spies. */
let real: Pick<MockApi, "send" | "steer">;

/** A server of its own; its calls are spied on first, since the view takes them as it mounts. */
const serve = () => {
  api = createMockApi({ speed: 0, autoplay: false });
  real = { send: api.send.bind(api), steer: api.steer.bind(api) };
  for (const method of ["send", "steer", "messageStatus"] as const) vi.spyOn(api, method);
};

/** An answer that never came back, as a dropped socket rejects a call. */
const LOST = Object.assign(new Error("the socket closed"), { _tag: "RpcClientError" });

const heightOf = (element: HTMLElement) => (element.dataset["index"] === undefined ? 4_000 : 40);

beforeEach(async () => {
  sessionStorage.clear();
  useServerSettings.setState({ settings: DEFAULT_SETTINGS });
  // happy-dom lays nothing out: a tall view of short rows lets the transcript draw them all.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return DOMRect.fromRect({ width: 800, height: heightOf(this) });
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return heightOf(this);
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(4_000);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  serve();
  abort = new AbortController();
  void (async () => {
    for await (const event of api.events(abort.signal))
      act(() => useThreadsStore.getState().applyEvent(event));
  })();
  await waitFor(() => expect(useThreadsStore.getState().byId[REST]).toBeDefined());
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetOutgoing();
  abort.abort();
  useDraftStore.setState({ text: {}, edits: {} });
  vi.restoreAllMocks();
});

const open = async (threadId: ThreadId) => {
  await renderInRouter(<ThreadView threadId={threadId} focused />, { api });
  const box = await screen.findByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
  await waitFor(() => expect(feedLoaded(threadId)).toBe(true));
  await waitFor(() => expect(screen.queryByTestId("transcript-loading")).toBeNull());
  return box;
};
const press = (box: HTMLTextAreaElement, text: string, key: object = {}) => {
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter", ...key });
};
const messages = (text: string) =>
  screen.queryAllByTestId("message-user").filter((each) => each.textContent?.includes(text));
const queued = (text: string) =>
  screen.queryAllByTestId("queue-item").filter((each) => each.textContent?.includes(text));
const atRest = () =>
  waitFor(() => expect(useThreadsStore.getState().byId[REST]?.status).toBe("idle"));
const line = () => screen.queryByTestId("message-outgoing");

/** Holds each call of `method` until `go`, then has it done, answered or lost on the way back. */
const hold = (method: "send" | "steer") => {
  const gates: (() => void)[] = [];
  const done = real[method] as (...args: unknown[]) => Promise<unknown>;
  const spy = vi.spyOn(api, method).mockImplementation(async (...args: unknown[]) => {
    await new Promise<void>((resolve) => gates.push(resolve));
    return (await done(...args)) as never;
  });
  return { spy, go: (n = 0) => act(async () => gates[n]!()) };
};

it("stands in the conversation at once, and the server's copy takes its place in the same row", async () => {
  const box = await open(REST);
  const { spy, go } = hold("send");
  press(box, "Ship the docs");
  expect(box.value).toBe("");
  expect(messages("Ship the docs")).toHaveLength(1);
  expect(line()?.textContent).toContain(OUTGOING_WORDS.sending);
  expect(within(line()!).getByRole("status").textContent).toBe(OUTGOING_WORDS.sending);
  const row = messages("Ship the docs")[0]!.closest("[data-index]");
  await waitFor(() => expect(spy).toHaveBeenCalled());
  await go();
  await waitFor(() => expect(line()).toBeNull());
  expect(messages("Ship the docs")).toHaveLength(1);
  expect(messages("Ship the docs")[0]!.closest("[data-index]")).toBe(row);
  await waitFor(() => expect(useOutgoingStore.getState().all).toEqual([]));
});

it("draws its files with it, by the names they were given", async () => {
  await open(REST);
  hold("send");
  const input: UserInput = {
    text: "Look at this",
    attachments: [{ path: "/data/attachments/a b.txt", name: "notes.txt" }],
  };
  act(
    () =>
      void sendOut(
        api,
        { threadId: REST, input, typed: input.text, how: "send" },
        Promise.resolve({}),
        { restore: () => false, release: () => {} },
      ),
  );
  const file = within(messages("Look at this")[0]!).getByTestId("message-attachment");
  expect(file.textContent).toBe("notes.txt");
  expect(file.getAttribute("title")).toBe("/data/attachments/a b.txt");
});

it("keeps a steer in the conversation until it is answered, also while the queue holds it", async () => {
  const box = await open(BUSY);
  const answer = Promise.withResolvers<void>();
  const spy = vi.spyOn(api, "steer").mockReturnValue(answer.promise);
  press(box, "Use the fake clock");
  expect(messages("Use the fake clock")).toHaveLength(1);
  expect(queued("Use the fake clock")).toHaveLength(0);
  await waitFor(() => expect(spy).toHaveBeenCalled());
  // On its way into the turn the server keeps it on the queue.
  const { clientMessageId } = spy.mock.calls[0]![2]!;
  const input = { text: "Use the fake clock", clientMessageId: clientMessageId! };
  act(() =>
    useThreadsStore.getState().applyEvent({
      type: "thread.queue",
      threadId: BUSY,
      queue: [{ id: "q-1" as never, input }],
    }),
  );
  expect(messages("Use the fake clock")).toHaveLength(1);
  expect(queued("Use the fake clock")).toHaveLength(0);
  // Kept there for good, as the agent couldn't take it: now the queue shows it, and only that.
  await act(async () => answer.resolve());
  expect(messages("Use the fake clock")).toHaveLength(0);
  expect(queued("Use the fake clock")).toHaveLength(1);
});

it("stands in the queue at once behind a running turn, in the row it keeps", async () => {
  const box = await open(BUSY);
  const { spy, go } = hold("send");
  press(box, "Then the changelog", { altKey: true });
  expect(queued("Then the changelog")).toHaveLength(1);
  expect(messages("Then the changelog")).toHaveLength(0);
  expect(within(queued("Then the changelog")[0]!).getByRole("status").textContent).toBe(
    OUTGOING_WORDS.sending,
  );
  await waitFor(() => expect(spy).toHaveBeenCalled());
  await go();
  await waitFor(() => expect(line()).toBeNull());
  expect([...queued("Then the changelog"), ...messages("Then the changelog")]).toHaveLength(1);
});

const bothAgain = () => [...messages("Again"), ...queued("Again")];

it("keeps two messages in the order they were sent, and two of the same words two", async () => {
  const box = await open(REST);
  const { spy, go } = hold("send");
  press(box, "Again");
  press(box, "Again");
  expect(bothAgain()).toHaveLength(2);
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  const ids = spy.mock.calls.map(([, , options]) => options?.clientMessageId);
  expect(new Set(ids).size).toBe(2);
  expect(useOutgoingStore.getState().all.map(({ id }) => id)).toEqual(ids);
  await go(0);
  expect(bothAgain()).toHaveLength(2);
  await go(1);
  await waitFor(() => expect(line()).toBeNull());
  await waitFor(() => expect(bothAgain()).toHaveLength(2));
});

it("lets no message leave before one sent earlier, however long that one waits for its grant", async () => {
  await open(REST);
  const grant = Promise.withResolvers<HostedSiteWord>();
  const keeps = { restore: () => false, release: () => {} };
  const send = (text: string, word: Promise<HostedSiteWord>) =>
    sendOut(api, { threadId: REST, input: { text }, typed: text, how: "send" }, word, keeps);
  const both = [send("First", grant.promise), send("Second", Promise.resolve({}))];
  await act(async () => {});
  expect(api.send).not.toHaveBeenCalled();
  grant.resolve({});
  await act(() => Promise.all(both));
  expect(vi.mocked(api.send).mock.calls.map(([, { text }]) => text)).toEqual(["First", "Second"]);
});

it("says it wasn't sent when the server refuses it, and gives the words back or tries again", async () => {
  const box = await open(REST);
  const spy = vi.spyOn(api, "send").mockRejectedValue(new Error("the folder is gone"));
  press(box, "Fix the build");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain("the folder is gone"),
  );
  expect(messages("Fix the build")).toHaveLength(1);
  expect(screen.getByRole("alert").textContent).toContain(OUTGOING_WORDS.failed);
  fireEvent.change(box, { target: { value: "Newer words" } });
  fireEvent.click(screen.getByRole("button", { name: OUTGOING_WORDS.back }));
  expect(box.value).toBe("Fix the build\n\nNewer words");
  expect(messages("Fix the build")).toHaveLength(0);
  press(box, "Fix the build now");
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  spy.mockImplementation(real.send);
  fireEvent.click(screen.getByRole("button", { name: OUTGOING_WORDS.again }));
  await waitFor(() => expect(line()).toBeNull());
  expect(messages("Fix the build now")).toHaveLength(1);
});

it("settles a lost answer by the id: once when the server has it, sent again under it when it hasn't", async () => {
  const box = await open(REST);
  const spy = vi.spyOn(api, "send").mockImplementationOnce(async (...args) => {
    await real.send(...args);
    throw LOST;
  });
  press(box, "Taken, answer lost");
  await waitFor(() => expect(useOutgoingStore.getState().all).toEqual([]));
  expect(messages("Taken, answer lost")).toHaveLength(1);
  expect(spy).toHaveBeenCalledTimes(1);
  await atRest();

  spy.mockImplementationOnce(async () => {
    throw LOST;
  });
  press(box, "Never arrived");
  await waitFor(() => expect(useOutgoingStore.getState().all).toEqual([]));
  expect(messages("Never arrived")).toHaveLength(1);
  // Under the same id, so one that arrives late after all is still the same message.
  const [once, again] = spy.mock.calls.slice(-2).map(([, , options]) => options?.clientMessageId);
  expect(again).toBe(once);
});

it("says it isn't known while the connection is away, and settles it when it is back", async () => {
  const box = await open(REST);
  const feed = Symbol("feed");
  const status = vi.spyOn(api, "messageStatus");
  vi.spyOn(api, "send").mockImplementationOnce(async () => {
    api.connection.failed(feed, 1, Date.now() + 60_000);
    throw LOST;
  });
  press(box, "Into the tunnel");
  await waitFor(() => expect(line()?.textContent).toContain(OUTGOING_WORDS.checking));
  expect(messages("Into the tunnel")).toHaveLength(1);
  expect(status).not.toHaveBeenCalled();
  act(() => api.connection.opened(feed));
  await waitFor(() => expect(line()).toBeNull());
  expect(status).toHaveBeenCalledTimes(1);
  expect(messages("Into the tunnel")).toHaveLength(1);
});

it("doesn't say it wasn't sent when an earlier try may have arrived and nothing is heard since", async () => {
  await open(REST);
  const feed = Symbol("feed");
  const at = Date.now();
  act(() =>
    useOutgoingStore.getState().add({
      id: "tried-before",
      base: "/",
      threadId: REST,
      input: { text: "Tried before" },
      typed: "Tried before",
      how: "send",
      place: "conversation",
      at,
      state: "unknown",
      attempted: true,
    }),
  );
  api.connection.failed(feed, 1, at + 600_000);
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: OUTGOING_WORDS.again }));
  await act(() => vi.advanceTimersByTimeAsync(RECONNECT_WAIT_MS + 1_000));
  expect(line()?.textContent).toContain(OUTGOING_WORDS.checking);
  // Too long ago to send unasked: the server is asked, never had it, and only then it says so.
  api.connection.opened(feed);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByRole("alert").textContent).toContain("Not sent");
  expect(api.messageStatus).toHaveBeenCalledTimes(1);
  expect(api.send).not.toHaveBeenCalled();
});

it("says so by the box when one put back arrives after all, before the edited one is sent", async () => {
  const box = await open(REST);
  let first: Parameters<MockApi["send"]> | undefined;
  vi.mocked(api.send).mockImplementationOnce(async (...args) => {
    first = args;
    throw LOST;
  });
  vi.mocked(api.messageStatus).mockResolvedValueOnce({ state: "unfinished" });
  press(box, "Original words");
  fireEvent.click(await screen.findByRole("button", { name: OUTGOING_WORDS.back }));
  expect(box.value).toBe("Original words");
  expect(document.activeElement).toBe(box);
  expect(messages("Original words")).toHaveLength(0);
  const note = screen.getByTestId("put-back-note");
  expect(note.textContent).toContain(PUT_BACK_WORDS["may arrive"]);
  await act(async () => void (await real.send(...first!)));
  await waitFor(() => expect(note.textContent).toContain(PUT_BACK_WORDS.arrived));
  expect(note.getAttribute("role")).toBe("alert");
  expect(messages("Original words")).toHaveLength(1);
  await atRest();
  press(box, "Something else");
  expect(screen.queryByTestId("put-back-note")).toBeNull();
});

it("shows one that hasn't left yet before an older server too", async () => {
  cleanup();
  sessionStorage.setItem(MOCK_SERVER_LACKS_KEY, "thread.messageStatus");
  serve();
  const box = await open(REST);
  const feed = Symbol("feed");
  act(() => api.connection.failed(feed, 1, Date.now() + 600_000));
  press(box, "Written offline");
  expect(messages("Written offline")).toHaveLength(1);
  expect(line()?.textContent).toContain(OUTGOING_WORDS.waiting);
  act(() => api.connection.opened(feed));
  await waitFor(() => expect(line()).toBeNull());
  await waitFor(() => expect(messages("Written offline")).toHaveLength(1));
});

it("keeps the words where the thread was once it closes, to copy, and in it when it reopens", async () => {
  const box = await open(REST);
  const { thread } = useThreadsStore.getState().byId[REST]!;
  act(() => api.connection.failed(Symbol("feed"), 1, Date.now() + 600_000));
  press(box, "Words I wrote");
  act(() => useThreadsStore.getState().applyEvent({ type: "thread.removed", threadId: REST }));
  const kept = await screen.findByTestId("unsent-words");
  expect(kept.textContent).toContain("Words I wrote");
  expect(kept.textContent).toContain("Not sent: the thread was closed");
  const copied = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: copied } });
  fireEvent.click(within(kept).getByRole("button", { name: "Copy" }));
  vi.unstubAllGlobals();
  expect(copied).toHaveBeenCalledWith("Words I wrote");
  act(() => useThreadsStore.getState().applyEvent({ type: "thread.upsert", thread }));
  fireEvent.click(await screen.findByRole("button", { name: OUTGOING_WORDS.back }));
  expect(useDraftStore.getState().text[REST]).toBe("Words I wrote");
});

it("asks again about one still being taken, and sends no second", async () => {
  const box = await open(REST);
  let first: Parameters<MockApi["send"]> | undefined;
  const spy = vi.mocked(api.send).mockImplementationOnce(async (...args) => {
    first = args;
    throw LOST;
  });
  vi.mocked(api.messageStatus).mockResolvedValueOnce({ state: "underWay" });
  press(box, "Being taken");
  await waitFor(() => expect(api.messageStatus).toHaveBeenCalled());
  expect(line()?.textContent).toContain(OUTGOING_WORDS.sending);
  await act(async () => void (await real.send(...first!)));
  await waitFor(() => expect(useOutgoingStore.getState().all).toEqual([]), { timeout: 3_000 });
  expect(messages("Being taken")).toHaveLength(1);
  expect(spy).toHaveBeenCalledTimes(1);
});

it("says it may have arrived when the server stopped halfway, and tries again as a new message", async () => {
  const box = await open(REST);
  const spy = vi.spyOn(api, "send").mockRejectedValueOnce(LOST);
  vi.spyOn(api, "messageStatus").mockResolvedValueOnce({ state: "unfinished" });
  press(box, "Half taken");
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(OUTGOING_WORDS.unknown),
  );
  const [first] = useOutgoingStore.getState().all;
  fireEvent.click(screen.getByRole("button", { name: OUTGOING_WORDS.again }));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  expect(spy.mock.lastCall![2]?.clientMessageId).not.toBe(first!.id);
});

it("is still there after a reload, and is asked about instead of sent again", async () => {
  const box = await open(REST);
  const spy = vi.spyOn(api, "send").mockImplementation(async (...args) => {
    if (args[1].text === "Arrived") await real.send(...args);
    return new Promise<never>(() => {});
  });
  press(box, "Arrived");
  press(box, "Cut off");
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  // A reloaded page knows nothing of the calls the last one had under way, as this one would.
  const cutOff = useOutgoingStore.getState().all.find(({ typed }) => typed === "Cut off")!;
  const kept = sessionStorage.getItem("gram.outgoing")!.replaceAll(cutOff.id, "from-before");
  cleanup();
  resetOutgoing();
  sessionStorage.setItem("gram.outgoing", kept);
  await act(async () => useOutgoingStore.persist.rehydrate());
  expect(useOutgoingStore.getState().all.map(({ state }) => state)).toEqual([
    "checking",
    "checking",
  ]);
  await open(REST);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Not sent"));
  await waitFor(() => expect(messages("Arrived")).toHaveLength(1));
  expect([...messages("Cut off"), ...queued("Cut off")]).toHaveLength(1);
  expect(spy).toHaveBeenCalledTimes(2);
});

it("shows nothing before an older server does, whose copies carry no id, and never loses a failed one", async () => {
  cleanup();
  sessionStorage.setItem(MOCK_SERVER_LACKS_KEY, "thread.messageStatus");
  serve();
  const box = await open(REST);
  const { spy, go } = hold("send");
  press(box, "To an old server");
  await waitFor(() => expect(spy).toHaveBeenCalled());
  expect(messages("To an old server")).toHaveLength(0);
  await go();
  await waitFor(() => expect(messages("To an old server")).toHaveLength(1));
  await atRest();
  spy.mockRejectedValueOnce(LOST);
  press(box, "Lost on the way");
  await waitFor(() => expect(messages("Lost on the way")).toHaveLength(1));
  const [once, again] = spy.mock.calls.slice(-2).map(([, , options]) => options?.clientMessageId);
  expect(again).toBe(once);
  await atRest();
  spy.mockRejectedValueOnce(Object.assign(new Error("not now"), { _tag: "InvalidState" }));
  press(box, "Refused there");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Not sent: not now"));
});
