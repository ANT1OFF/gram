// @vitest-environment happy-dom
import {
  MESSAGE_USER,
  REPLY_REMINDER,
  type GramUIMessage,
  type Thread,
  type ThreadId,
  type ThreadStatus,
  type WorkspaceId,
} from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMockApi, type MockApi } from "@/api/mock";
import type { ApiThreadFeedEvent } from "@/api/types";
import { EMPTY_SHELL, useEmbedShell } from "@/embed/store";
import { renderInRouter } from "@/panels/test-utils";
import { ACTIVITY_DEFAULT, useActivity } from "@/stores/activity";
import { useThreadsStore } from "@/stores/threads";

import { SILENT_AFTER_MS } from "./silent-turn-line";
import { ThreadView } from "./thread-view";
import { TranscriptViewContext, type TranscriptView } from "./transcript-view";

const SEEDED = "t-docs" as ThreadId;

type Part = GramUIMessage["parts"][number];

const said = (text: string): Part => ({ type: "text", text, state: "done" });
const thought = (text: string): Part => ({ type: "reasoning", text, state: "done" });
const call = (id: string, toolName: string, input: unknown, output: unknown = "ok"): Part => ({
  type: "dynamic-tool",
  toolName,
  toolCallId: id,
  state: "output-available",
  input,
  output,
});
const sent = (id: string, text: string, more = false): Part =>
  call(id, MESSAGE_USER, { text, ...(more ? { more } : {}) });

const person = (id: string, text: string): GramUIMessage => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});
const reminder = (id: string): GramUIMessage => ({
  ...person(id, REPLY_REMINDER),
  metadata: { author: "server" },
});
const agent = (id: string, ...parts: readonly Part[]): GramUIMessage => ({
  id,
  role: "assistant",
  parts: [...parts],
});

let api: MockApi;

beforeEach(async () => {
  // happy-dom lays nothing out; a tall viewport lets the virtualized transcript render its rows.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: 800, height: 4_000 }),
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(4_000);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(4_000);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  api = createMockApi({ speed: 0, autoplay: false });
  const abort = new AbortController();
  for await (const event of api.events(abort.signal)) {
    useThreadsStore.getState().applyEvent(event);
    if (event.type === "threads.snapshot") break;
  }
  abort.abort();
});

afterEach(() => {
  cleanup();
  useEmbedShell.setState(EMPTY_SHELL);
  useActivity.setState(ACTIVITY_DEFAULT);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

let made = 0;
/** A thread of the test's own: a feed outlives its page for a while, so none is shared. */
const newThread = (status: ThreadStatus, replies?: "sent"): ThreadId => {
  const threadId = `t-simple-${++made}` as ThreadId;
  const { applyEvent, byId } = useThreadsStore.getState();
  const thread = {
    ...byId[SEEDED]!.thread,
    id: threadId,
    ...(replies === undefined
      ? {}
      : { profile: { source: { id: "assistant", version: "1" }, name: "Assistant", replies } }),
  } as Thread;
  act(() => {
    applyEvent({ type: "thread.upsert", thread });
    applyEvent({ type: "thread.status", threadId, status });
  });
  return threadId;
};

/** The thread with these messages, as a page that names its view shows it. */
const show = async (
  messages: readonly GramUIMessage[],
  {
    view = "simple",
    running = false,
    replies,
    onShowDetails,
    prepare,
  }: {
    view?: TranscriptView | undefined;
    running?: boolean;
    replies?: "sent";
    prepare?: (threadId: ThreadId) => void;
    onShowDetails?: () => void;
  } = {},
) => {
  async function* threadFeed(): AsyncIterable<ApiThreadFeedEvent> {
    yield { type: "subscribed" };
    yield { type: "messages", messages: [...messages] };
    yield { type: "caughtUp", rev: 1 };
  }
  const threadId = newThread(running ? "running" : "idle", replies);
  prepare?.(threadId);
  const page = await renderInRouter(
    <TranscriptViewContext value={{ view, showDetails: onShowDetails }}>
      <ThreadView threadId={threadId} focused={false} />
    </TranscriptViewContext>,
    { api: Object.assign(Object.create(api) as MockApi, { threadFeed }) },
  );
  await waitFor(() => expect(page.container.querySelector("[data-message-id]")).not.toBeNull(), {
    timeout: 10_000,
  });
  return page;
};

const LOOKED_UP = [
  thought("They want the number of open orders."),
  said("Let me query the orders table."),
  call("c1", "Bash", { command: "psql -c 'select count(*)'" }, "42"),
];

const inBackground = (threadId: ThreadId) =>
  act(() =>
    useThreadsStore.getState().applyEvent({
      type: "thread.background",
      threadId,
      tasks: [{ taskId: "b1", kind: "shell", description: "The build", startedAt: Date.now() }],
    }),
  );
const asOrchestrator = (threadId: ThreadId) =>
  act(() => {
    const { applyEvent, byId } = useThreadsStore.getState();
    const thread = { ...byId[threadId]!.thread, role: "orchestrator" } as Thread;
    applyEvent({ type: "thread.upsert", thread });
  });
const digest = (id: string): GramUIMessage => ({
  id,
  role: "user",
  metadata: { author: "server" },
  parts: [
    { type: "text", text: "Orchestration digest" },
    {
      type: "data-orchestration-digest",
      data: {
        kind: "orchestration",
        variant: "digest",
        generation: 1,
        workspaceId: "w-1" as WorkspaceId,
        workspaceName: "Shop",
        reasons: ["wake"],
        changes: [],
        reports: [],
        features: [],
        budget: { liveWorkers: 1, maxConcurrentWorkers: 4, costUsdToday: 0 },
        notes: [],
      },
    },
  ],
});

describe("a chat that sends its answers, outside the simple view", () => {
  it("shows them where the reader hides the work", async () => {
    useActivity.setState({ thread: false });
    await show(
      [
        person("u1", "How many orders are open?"),
        agent("a1", ...LOOKED_UP, sent("m1", "There are 42.")),
      ],
      { view: undefined },
    );
    expect((await screen.findByTestId("sent-message")).textContent).toContain("There are 42.");
    expect(screen.queryByTestId("tool-card")).toBeNull();
  });
});

describe("a chat in the simple view", () => {
  it.each(["simple", undefined] as const)(
    "shows an orchestrator's answer after a quiet update (view: %s)",
    async (view) => {
      await show(
        [
          person("u1", "How many orders are open?"),
          agent("a1", sent("m1", "A worker is looking.", true)),
          digest("d1"),
          agent("a2", sent("m2", "There are 42.")),
        ],
        { view, prepare: asOrchestrator },
      );
      await screen.findByText("There are 42.");
      expect(screen.getAllByTestId("sent-message")).toHaveLength(2);
    },
  );

  it("draws no update rows for an orchestrator", async () => {
    await show(
      [person("u1", "Hello"), agent("a1", sent("m1", "Hi.")), digest("d1"), agent("a2", said(""))],
      { prepare: asOrchestrator },
    );
    await screen.findByText("Hi.");
    expect(document.querySelector('[data-message-id="d1"]')?.textContent ?? "").toBe("");
  });

  it("says it is working, not that it stopped, while its work goes on in the background", async () => {
    await show([person("u1", "Build it"), agent("a1", ...LOOKED_UP)], { prepare: inBackground });
    expect(await screen.findByText(/Working/u)).toBeTruthy();
    expect(screen.queryByTestId("silent-turn")).toBeNull();
  });

  it("shows what the person said and what they were sent, and none of the work", async () => {
    await show([
      person("u1", "How many orders are open?"),
      agent("a1", ...LOOKED_UP, sent("m1", "There are **42** open orders."), said("Sent it.")),
    ]);
    expect(await screen.findByText("How many orders are open?")).toBeTruthy();
    const messages = screen.getAllByTestId("sent-message");
    expect(messages.map((each) => each.textContent?.trim())).toEqual(["There are 42 open orders."]);
    expect(screen.queryByText("Let me query the orders table.")).toBeNull();
    expect(screen.queryByText("Sent it.")).toBeNull();
    expect(screen.queryByTestId("tool-group")).toBeNull();
    expect(screen.queryByTestId("tool-card")).toBeNull();
    expect(screen.queryByTestId("silent-turn")).toBeNull();
  });

  it("keeps a question the agent asked, with what the person answered", async () => {
    const question = "Which orders?";
    await show([
      person("u1", "How many orders are open?"),
      agent(
        "a1",
        call(
          "q1",
          "AskUserQuestion",
          { questions: [{ question }] },
          { answers: { [question]: "EU" } },
        ),
        call("q2", "AskUserQuestion", { questions: [{ question }] }, { answers: {} }),
        sent("m1", "There are 42."),
      ),
    ]);
    const asked = await screen.findAllByTestId("answered-question");
    expect(asked.map((each) => each.textContent)).toEqual(["Which orders?EU"]);
  });

  it("shows the same message, and the work, in the detailed view", async () => {
    await show(
      [
        person("u1", "How many orders are open?"),
        agent("a1", ...LOOKED_UP, sent("m1", "There are **42** open orders.")),
      ],
      { view: "detailed" },
    );
    expect((await screen.findByTestId("sent-message")).textContent).toContain(
      "There are 42 open orders.",
    );
    expect(screen.getByText("Let me query the orders table.")).toBeTruthy();
    expect(screen.getByTestId("tool-card").dataset["tool"]).toBe("Bash");
  });

  it("shows the closing words of an agent that forgot to send its answer", async () => {
    await show([
      person("u1", "How many orders are open?"),
      agent("a1", ...LOOKED_UP, said("There are 42 open orders.")),
    ]);
    expect(await screen.findByText("There are 42 open orders.")).toBeTruthy();
    expect(screen.queryByText("Let me query the orders table.")).toBeNull();
    expect(screen.queryByTestId("silent-turn")).toBeNull();
  });

  it("says so when the agent stopped without a word, with a way to see what it did", async () => {
    const onShowDetails = vi.fn();
    await show(
      [
        person("u1", "How many orders are open?"),
        agent("a1", call("c1", "Bash", { command: "psql" }, "42")),
      ],
      { onShowDetails },
    );
    expect((await screen.findByTestId("silent-turn")).textContent).toContain(
      "The agent stopped without sending an answer.",
    );
    fireEvent.click(screen.getByTestId("silent-turn-details"));
    expect(onShowDetails).toHaveBeenCalledOnce();
  });

  it("hides Gram's reminder, and shows the answer it brought", async () => {
    await show([
      person("u1", "How many orders are open?"),
      agent("a1", call("c1", "Bash", { command: "psql" }, "42")),
      reminder("r1"),
      agent("a2", sent("m1", "There are 42 open orders.")),
    ]);
    expect((await screen.findByTestId("sent-message")).textContent).toContain("42 open orders");
    expect(screen.queryByText(REPLY_REMINDER)).toBeNull();
    expect(screen.queryByTestId("reply-reminder")).toBeNull();
    expect(screen.queryByTestId("silent-turn")).toBeNull();
  });

  it("says the agent stopped when the reminder brought nothing either", async () => {
    await show([
      person("u1", "How many orders are open?"),
      agent("a1", call("c1", "Bash", { command: "psql" }, "42")),
      reminder("r1"),
      agent("a2", thought("Nothing to add.")),
    ]);
    expect(await screen.findByTestId("silent-turn")).toBeTruthy();
  });

  it("says it is working while a turn runs, and shows none of its words before they are its last", async () => {
    await show([person("u1", "How many orders are open?"), agent("a1", ...LOOKED_UP)], {
      running: true,
    });
    expect(await screen.findByTestId("working-line")).toBeTruthy();
    expect(screen.queryByText("Let me query the orders table.")).toBeNull();
    expect(screen.queryByTestId("silent-turn")).toBeNull();
  });

  it("keeps an embedding app's card, without the call's own row", async () => {
    useEmbedShell.setState({
      toolCards: [{ tool: "mcp__acme__create_order", component: () => <p>Order for a lamp</p> }],
    });
    await show([
      person("u1", "Order a lamp"),
      agent(
        "a1",
        call("c1", "mcp__acme__create_order", { item: "Lamp" }, { id: "ord_7" }),
        sent("m1", "Ordered."),
      ),
    ]);
    expect((await screen.findByTestId("host-tool-card")).textContent).toBe("Order for a lamp");
    expect(screen.queryByTestId("tool-card")).toBeNull();
  });
});

describe("a silent turn of a thread Gram is about to remind", () => {
  it("waits a moment before it says the agent stopped", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    await show(
      [
        person("u1", "How many orders are open?"),
        agent("a1", call("c1", "Bash", { command: "psql" }, "42")),
      ],
      { replies: "sent" },
    );
    expect(screen.queryByTestId("silent-turn")).toBeNull();
    act(() => void vi.advanceTimersByTime(SILENT_AFTER_MS - 1));
    expect(screen.queryByTestId("silent-turn")).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(
      await screen.findByTestId("silent-turn", undefined, { timeout: SILENT_AFTER_MS + 3_000 }),
    ).toBeTruthy();
  }, 15_000);
});
