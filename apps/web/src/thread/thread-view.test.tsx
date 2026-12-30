// @vitest-environment happy-dom
import { NotImplemented, ThreadNotFound, type ThreadId } from "@gram/contracts";
import * as Stream from "effect/Stream";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMockApi, type MockApi } from "@/api/mock";
import type { ApiServerEvent } from "@/api/types";
import { renderInRouter } from "@/panels/test-utils";
import { feedMessages, useServerEvents } from "@/stores/feeds";
import { useThreadsStore } from "@/stores/threads";

import { pendingRestartHint } from "@/composer/pending-restart";

import { ThreadView } from "./thread-view";
import { useTraceViewStore } from "./trace-view-store";

const FLAKY = "t-flaky" as ThreadId;
let api: MockApi;

/** The store as a fresh snapshot of the server leaves it. */
const resync = async () => {
  const abort = new AbortController();
  for await (const event of api.events(abort.signal)) {
    useThreadsStore.getState().applyEvent(event);
    if (event.type === "threads.snapshot") break;
  }
  abort.abort();
};

/** The list the store has, as a server that doesn't name `threadId` in it would send it. */
const listWithout = (threadId: ThreadId): ApiServerEvent => ({
  type: "threads.snapshot",
  threads: Object.values(useThreadsStore.getState().byId).filter(
    ({ thread }) => thread.id !== threadId,
  ),
});

const nothing = () => undefined;

function App({ threadId }: { threadId: ThreadId }) {
  useServerEvents();
  return <ThreadView threadId={threadId} focused={false} />;
}

/** The mock server, whose events the test sends and whose event stream it drops. */
const connect = () => {
  const server = createMockApi({ speed: 0, autoplay: false });
  let send: (event: ApiServerEvent) => void = nothing;
  let drop: () => void = nothing;
  vi.spyOn(server, "events").mockImplementation(async function* (signal, dropped) {
    const queued: ApiServerEvent[] = [];
    let wake: () => void = nothing;
    send = (event) => {
      queued.push(event);
      wake();
    };
    drop = () => dropped?.();
    signal.addEventListener("abort", () => wake());
    while (!signal.aborted) {
      const next = queued.shift();
      if (next === undefined) await new Promise<void>((resolve) => (wake = resolve));
      else yield next;
    }
  });
  return {
    server,
    send: (event: ApiServerEvent) => act(async () => send(event)),
    drop: () => act(async () => drop()),
  };
};

beforeEach(async () => {
  api = createMockApi({ speed: 0, autoplay: false });
  await resync();
});

afterEach(() => {
  cleanup();
  useTraceViewStore.setState({ open: {} });
  vi.useRealTimers();
});

describe("ThreadView usage ring", () => {
  it("shows the summary's usage when the feed has none, across a resubscribe", async () => {
    const DOCS = "t-docs" as ThreadId;
    useThreadsStore.getState().applyEvent({
      type: "thread.usage",
      threadId: DOCS,
      usage: {
        tokens: { inputTokens: 42_000, outputTokens: 1_200 },
        contextWindow: 200_000,
        contextTokens: 43_000,
      },
    });
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });
    expect((await screen.findByTestId("usage-ring")).getAttribute("aria-label")).toBe(
      "Context: 22% of the window used",
    );
    cleanup();

    // A remount subscribes to the feed again, which starts over from the stored messages.
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });
    expect((await screen.findByTestId("usage-ring")).getAttribute("aria-label")).toBe(
      "Context: 22% of the window used",
    );
  });

  it("follows the hub's usage while the turn is still running", async () => {
    const DOCS = "t-docs" as ThreadId;
    const apply = (contextTokens: number) =>
      useThreadsStore.getState().applyEvent({
        type: "thread.usage",
        threadId: DOCS,
        usage: {
          tokens: { inputTokens: contextTokens, outputTokens: 100 },
          contextWindow: 200_000,
          contextTokens,
        },
      });
    apply(20_000);
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });
    const ring = await screen.findByTestId("usage-ring");
    expect(ring.getAttribute("aria-label")).toBe("Context: 10% of the window used");

    act(() => apply(120_000));
    expect(ring.getAttribute("aria-label")).toBe("Context: 60% of the window used");
  });
});

describe("ThreadView before the list of threads", () => {
  const RUNNING = "t-flaky" as ThreadId;
  beforeEach(() => useThreadsStore.setState(useThreadsStore.getInitialState(), true));

  it("shows the opened thread without waiting for the list, and gives way to it", async () => {
    const fetched = await api.threadSummary(RUNNING);
    await renderInRouter(<ThreadView threadId={RUNNING} focused={false} />, { api });
    await screen.findByTestId("thread-view");
    const state = useThreadsStore.getState();
    expect(state.ready).toBe(false);
    expect(state.byId[RUNNING]?.status).toBe(fetched.status);
    act(() => state.applyEvent({ type: "threads.snapshot", threads: [] }));
    expect(screen.queryByTestId("thread-view")).toBeNull();
    act(() => state.showBeforeList(fetched));
    expect(useThreadsStore.getState().byId).toEqual({});
  });

  it("waits for the list with a server that can't be asked for one thread", async () => {
    vi.spyOn(api, "threadSummary").mockRejectedValue(new NotImplemented({ rpc: "thread.summary" }));
    await renderInRouter(<ThreadView threadId={RUNNING} focused={false} />, { api });
    expect(await screen.findByText("Loading…")).toBeTruthy();
    await act(resync);
    expect(await screen.findByTestId("thread-view")).toBeTruthy();
  });
});

describe("ThreadView while the list isn't the connection's own", () => {
  it("shows a thread made since the app was last mounted, not that it is gone", async () => {
    const older = listWithout(FLAKY);
    const first = connect();
    await renderInRouter(<App threadId={FLAKY} />, { api: first.server });
    await first.send(older);
    expect(await screen.findByTestId("thread-gone")).toBeTruthy();
    cleanup();

    const second = connect();
    await renderInRouter(<App threadId={FLAKY} />, { api: second.server });
    expect(await screen.findByTestId(/^thread-(view|gone)$/, {}, { timeout: 2_000 })).toBe(
      screen.queryByTestId("thread-view"),
    );
  });

  it("shows a thread made while the connection was down, and keeps the rows it had", async () => {
    const DOCS = "t-docs" as ThreadId;
    const list = listWithout(FLAKY);
    const { server, send, drop } = connect();
    const summary = vi.spyOn(server, "threadSummary").mockRejectedValue(new Error("no socket"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await renderInRouter(<App threadId={FLAKY} />, { api: server });
    await send(list);
    expect(await screen.findByTestId("thread-gone")).toBeTruthy();

    await drop();
    expect(screen.queryByTestId("thread-gone")).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(summary).toHaveBeenCalled();
    expect(useThreadsStore.getState().ready).toBe(true);
    expect(useThreadsStore.getState().byId[DOCS]).toBeDefined();
  });

  it("says the same of a thread the server won't show as of one that isn't there", async () => {
    const ANOTHERS = "t-anothers" as ThreadId;
    const list = listWithout(ANOTHERS);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: string[][] = [];
    for (const refusal of [
      new Error("That thread isn't there."),
      new ThreadNotFound({ threadId: ANOTHERS }),
    ]) {
      useThreadsStore.setState(useThreadsStore.getInitialState(), true);
      const { server, send } = connect();
      vi.spyOn(server, "threadSummary").mockRejectedValue(refusal);
      vi.spyOn(server, "threadFeed").mockImplementation(() =>
        Stream.toAsyncIterable(Stream.fail(new ThreadNotFound({ threadId: ANOTHERS }))),
      );
      const view = await renderInRouter(<App threadId={ANOTHERS} />, { api: server });
      const before = view.container.textContent ?? "";
      await send(list);
      await screen.findByTestId("thread-gone");
      seen.push([before, view.container.textContent ?? ""]);
      cleanup();
    }
    expect(seen[0]?.[0]).toContain("Loading…");
    expect(seen[0]?.[1]).toContain("This thread no longer exists.");
    expect(seen[0]).toEqual(seen[1]);
  });
});

describe("ThreadView startup explanation", () => {
  it("announces the full starting explanation and clears it when absent or no longer starting", async () => {
    const DOCS = "t-docs" as ThreadId;
    const detail =
      "Waiting for the previous Codex server to exit. Other sessions can keep working.";
    const apply = (status: "starting" | "running", explanation?: string) =>
      useThreadsStore.getState().applyEvent({
        type: "thread.status",
        threadId: DOCS,
        status,
        ...(explanation === undefined ? {} : { detail: explanation }),
      });
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });
    await screen.findByTestId("thread-view");
    expect(screen.queryByTestId("thread-starting-detail")).toBeNull();
    act(() => apply("starting", detail));
    const explanation = await screen.findByTestId("thread-starting-detail");
    expect(explanation.textContent).toBe(detail);
    expect(explanation.getAttribute("role")).toBe("status");
    expect(explanation.getAttribute("aria-live")).toBe("polite");
    act(() => apply("starting"));
    expect(screen.queryByTestId("thread-starting-detail")).toBeNull();
    act(() => apply("starting", detail));
    expect(screen.getByTestId("thread-starting-detail").textContent).toBe(detail);
    act(() => apply("running", detail));
    expect(screen.queryByTestId("thread-starting-detail")).toBeNull();
  });
});

describe("ThreadView pending restart", () => {
  it("shows a quiet glyph while a restart waits, saying what it waits for", async () => {
    const DOCS = "t-docs" as ThreadId;
    const { applyEvent } = useThreadsStore.getState();
    applyEvent({ type: "thread.pendingRestart", threadId: DOCS, reason: "mcpConfig" });
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });
    const glyph = await screen.findByTestId("pending-restart");
    expect(glyph.getAttribute("aria-label")).toBe("Restart pending: MCP config changed");
    expect(pendingRestartHint(useThreadsStore.getState().byId[DOCS])).toContain(
      "once this turn and the queue are done",
    );
    act(() =>
      applyEvent({
        type: "thread.background",
        threadId: DOCS,
        tasks: [{ taskId: "b1", kind: "shell", description: "Run the checks", startedAt: 1 }],
      }),
    );
    expect(pendingRestartHint(useThreadsStore.getState().byId[DOCS])).toContain(
      "once its background tasks finish",
    );

    act(() => applyEvent({ type: "thread.pendingRestart", threadId: DOCS }));
    expect(screen.queryByTestId("pending-restart")).toBeNull();
    expect(pendingRestartHint(useThreadsStore.getState().byId[DOCS])).toBeUndefined();
  });
});

describe("ThreadView of a thread the server doesn't have", () => {
  it("says it's gone instead of loading or reconnecting", async () => {
    const GONE = "t-gone" as ThreadId;
    const { thread } = useThreadsStore.getState().byId["t-docs"]!;
    useThreadsStore
      .getState()
      .applyEvent({ type: "thread.upsert", thread: { ...thread, id: GONE } });
    await renderInRouter(<ThreadView threadId={GONE} focused={false} />, { api });

    expect(await screen.findByTestId("thread-gone")).toBeTruthy();
    expect(screen.queryByTestId("thread-view")).toBeNull();
    expect(api.connection.get().status).not.toBe("reconnecting");
  });

  it("subscribes again when a closed thread is reopened under its id", async () => {
    const DARK = "t-dark" as ThreadId;
    const abort = new AbortController();
    void (async () => {
      for await (const event of api.events(abort.signal)) {
        act(() => useThreadsStore.getState().applyEvent(event));
      }
    })();
    await renderInRouter(<ThreadView threadId={DARK} focused={false} />, { api });
    await screen.findByTestId("thread-view");
    await vi.waitFor(() => expect(feedMessages(DARK).length).toBeGreaterThan(0));

    // The server's feed of a closed thread goes quiet; a resubscription is what fails.
    api.simulateDisconnect();
    await api.closeThread(DARK);
    expect(await screen.findByTestId("thread-gone")).toBeTruthy();
    await vi.waitFor(
      () => {
        api.connection.retryNow();
        expect(feedMessages(DARK)).toEqual([]);
      },
      { timeout: 5000 },
    );

    await api.reopenClosedThread();
    expect(await screen.findByTestId("thread-view")).toBeTruthy();
    abort.abort();
  }, 15_000);

  it("subscribes again on a snapshot that has the thread back, removal unseen", async () => {
    const DEPS = "t-deps" as ThreadId;
    await renderInRouter(<ThreadView threadId={DEPS} focused={false} />, { api });
    await screen.findByTestId("thread-view");
    await vi.waitFor(() => expect(feedMessages(DEPS).length).toBeGreaterThan(0));

    // Closed and reopened elsewhere while this window's event stream was down.
    api.simulateDisconnect();
    await api.closeThread(DEPS);
    await vi.waitFor(
      () => {
        api.connection.retryNow();
        expect(screen.queryByTestId("thread-gone")).not.toBeNull();
      },
      { timeout: 5000 },
    );
    await api.reopenClosedThread();

    const abort = new AbortController();
    for await (const event of api.events(abort.signal)) {
      act(() => useThreadsStore.getState().applyEvent(event));
      if (event.type === "threads.snapshot") break;
    }
    abort.abort();
    expect(await screen.findByTestId("thread-view")).toBeTruthy();
  }, 15_000);

  it("subscribes again when the reopened thread's summary beat the refusal", async () => {
    const PLAN = "t-plan" as ThreadId;
    const { thread } = useThreadsStore.getState().byId[PLAN]!;
    let refused = false;
    const racing = Object.assign(Object.create(api) as MockApi, {
      threadFeed: (threadId: ThreadId, signal: AbortSignal) => {
        if (refused) return api.threadFeed(threadId, signal);
        refused = true;
        return {
          [Symbol.asyncIterator]: () => ({
            next: async () => {
              useThreadsStore
                .getState()
                .applyEvent({ type: "thread.upsert", thread: { ...thread } });
              throw new ThreadNotFound({ threadId });
            },
          }),
        };
      },
    });
    await renderInRouter(<ThreadView threadId={PLAN} focused={false} />, { api: racing });
    expect(await screen.findByTestId("thread-view")).toBeTruthy();
    await vi.waitFor(() => expect(feedMessages(PLAN).length).toBeGreaterThan(0));
  });

  it("says it's gone once the thread list no longer has it", async () => {
    await renderInRouter(<ThreadView threadId={"t-removed" as ThreadId} focused={false} />, {
      api,
    });
    expect(await screen.findByTestId("thread-gone")).toBeTruthy();
  });
});

describe("ThreadView header", () => {
  it("shows the thread's pending wakes on a chip whose list cancels one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 8, 12, 0));
    const DOCS = "t-docs" as ThreadId;
    const at = Date.now() + 45 * 60_000;
    api.simulateThreadWake({ id: "w1", threadId: DOCS, at, note: "check the canary", setAt: 1 });
    api.simulateThreadWake({ id: "w2", threadId: FLAKY, at, note: "another thread's", setAt: 1 });
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });

    const chip = await screen.findByTestId("pane-wake");
    expect(chip.getAttribute("title")).toBe("Wakes at 12:45: check the canary");
    act(() => chip.click());
    const popup = await screen.findByTestId("pane-wake-popup");
    expect(popup.textContent).toContain("check the canary");
    expect(popup.textContent).not.toContain("another thread's");
    act(() => screen.getByRole("button", { name: /^Cancel the wake at / }).click());
    await vi.waitFor(async () =>
      expect((await api.listThreadWakes()).wakes.map((wake) => wake.id)).toEqual(["w2"]),
    );
  });

  it("labels a wake on the viewer's day by its time and one after midnight by its weekday", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 9, 8, 23, 30));
    const DOCS = "t-docs" as ThreadId;
    api.simulateThreadWake({
      id: "w1",
      threadId: DOCS,
      at: new Date(2026, 9, 8, 23, 45).getTime(),
      note: "tonight",
      setAt: 1,
    });
    api.simulateThreadWake({
      id: "w2",
      threadId: DOCS,
      at: new Date(2026, 9, 9, 0, 3).getTime(),
      note: "tomorrow",
      setAt: 1,
    });
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });

    const chip = await screen.findByTestId("pane-wake");
    expect(chip.getAttribute("title")).toBe(
      "Wakes at 23:45: tonight\nWakes at Fri 00:03: tomorrow",
    );
    expect(chip.getAttribute("aria-label")).toBe("2 wakes pending, the first at 23:45");
  });

  it("names a Codex thread's agent on the composer's model picker, not in the header", async () => {
    const { thread } = useThreadsStore.getState().byId[FLAKY]!;
    useThreadsStore.getState().applyEvent({
      type: "thread.upsert",
      thread: { ...thread, mode: "default", model: { agent: "codex", model: "gpt-5.5" } },
    });
    await renderInRouter(<ThreadView threadId={FLAKY} focused={false} />, { api });

    const header = await screen.findByTestId("pane-header");
    expect(header.textContent).not.toContain("Codex");
    const picker = screen.getByTestId("composer-choices");
    expect(picker.getAttribute("aria-description")).toBe("Codex");
    // Its instant tooltip says it before the model, as every toolbar control's does.
    fireEvent.focus(picker);
    const tip = await screen.findByText(/^Codex · gpt-5\.5/i);
    expect(tip.closest('[data-slot="tooltip-content"]')).not.toBeNull();
  });

  it("titles an orchestrator by its workspace even with workspaces off, with no branch in its header", async () => {
    const DOCS = "t-docs" as ThreadId;
    const { thread } = useThreadsStore.getState().byId[DOCS]!;
    useThreadsStore.getState().applyEvent({
      type: "thread.upsert",
      thread: { ...thread, role: "orchestrator", title: "Orchestrator · api" },
    });
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });

    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading.getAttribute("aria-label")).toBe("Orchestrator: api");
    expect(heading.textContent).not.toContain("Orchestrator ·");
    expect(screen.queryByTestId("branch-chip")).toBeNull();
  });
});

describe("ThreadView of a thread that waits for its machine", () => {
  const WAIT = "t-wait" as ThreadId;

  const open = async (awaitingMachine: { failed?: string } = {}) => {
    await api.simulateThread({
      id: WAIT,
      title: "Release notes",
      messages: [
        { role: "user", text: "Draft the release notes for 2.4." },
        { role: "user", text: "Keep it under 300 words." },
      ],
      awaitingMachine,
    });
    await resync();
    await renderInRouter(<ThreadView threadId={WAIT} focused={false} />, { api });
    return within(await screen.findByTestId("thread-view"));
  };

  it("shows the first message as the person's own, that the machine is starting, and what else waits", async () => {
    const view = await open();
    expect(view.getByTestId("pane-machine").textContent).toBe("machine starting");
    expect((await view.findByTestId("machine-wait-message")).textContent).toContain(
      "Draft the release notes for 2.4.",
    );
    expect(view.getByTestId("machine-wait-starting").textContent).toContain(
      "Starting this thread's machine",
    );
    // The rest of the queue stays over the prompt box, in the wait's words.
    const queue = view.getByTestId("queue");
    expect(queue.textContent).toContain("Queued · waits for the machine");
    expect(
      within(queue)
        .getAllByTestId("queue-item")
        .map((li) => li.textContent),
    ).toEqual(["Keep it under 300 words."]);
    expect(view.getByLabelText("Message").getAttribute("placeholder")).toBe(
      "Add a message. It is sent when the machine has started.",
    );
    expect(view.queryByText(/no longer joined/)).toBeNull();
  });

  it("queues what is sent while it waits, and holds the queue", async () => {
    await open();
    await expect(api.send(WAIT, { text: "And link the pull requests." })).resolves.toEqual({
      queued: true,
    });
    const queued = useThreadsStore.getState().byId[WAIT]?.queue ?? [];
    await api.queueSteer(WAIT, queued[0]!.id);
    await resync();
    expect((useThreadsStore.getState().byId[WAIT]?.queue ?? []).map((q) => q.input.text)).toEqual([
      "Draft the release notes for 2.4.",
      "Keep it under 300 words.",
      "And link the pull requests.",
    ]);
  });

  it("says the failure and follows the wait when it begins again", async () => {
    const view = await open({ failed: "The machine couldn't be started: no capacity." });
    expect(view.getByTestId("pane-machine").textContent).toBe("no machine");
    expect((await view.findByTestId("machine-wait-sentence")).textContent).toBe(
      "The machine couldn't be started: no capacity.",
    );
    expect(view.getByLabelText("Message").getAttribute("placeholder")).toBe(
      "Add a message. It is kept until a machine has started.",
    );
    // The wait begun again on the server, as `POST /threads/machine-wait` leaves it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60_000);
    act(() => api.simulateMachineWait(WAIT));
    await resync();
    expect((await view.findByTestId("machine-wait-starting")).textContent).toContain(
      "Starting a machine again",
    );
    expect(view.queryByTestId("machine-wait-failed")).toBeNull();
    expect(view.getByTestId("pane-machine").textContent).toBe("machine starting");
  });
});

describe("ThreadView trace", () => {
  it("keeps the conversation mounted while the trace loads, opens and closes", async () => {
    const DOCS = "t-docs" as ThreadId;
    await renderInRouter(<ThreadView threadId={DOCS} focused={false} />, { api });
    const transcript = await screen.findByTestId("transcript");
    expect(screen.queryByTestId("trace-view")).toBeNull();

    act(() => useTraceViewStore.getState().show(DOCS));
    // Keep the conversation visible while the optional view's cold import is in flight.
    expect(screen.queryByTestId("trace-view")).toBeNull();
    expect(transcript.closest(".hidden")).toBeNull();
    await screen.findByTestId("trace-view");
    expect(screen.getByTestId("transcript")).toBe(transcript);
    expect(transcript.closest(".hidden")).not.toBeNull();

    fireEvent.click(screen.getByTestId("trace-close"));
    expect(screen.queryByTestId("trace-view")).toBeNull();
    expect(screen.getByTestId("transcript")).toBe(transcript);
    expect(transcript.closest(".hidden")).toBeNull();
  });
});
