// @vitest-environment happy-dom
import type {
  AgentCapabilities,
  ProjectId,
  QueueItemId,
  ThreadId,
  ThreadSummary,
} from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import { servedAllBut } from "@/api/served";
import type { Api } from "@/api/types";
import { renderInRouter } from "@/panels/test-utils";
import { useThreadsStore } from "@/stores/threads";

import {
  QueueList,
  SEND_NOW_LABEL,
  STEER_AT_CARD_LABEL,
  STEER_LABEL,
  pastCardBlocked,
  steerBlocked,
} from "./queue-list";

const T = "t1" as ThreadId;

const summary: ThreadSummary = {
  status: "running",
  pendingRequests: [],
  capabilities: { steer: true } as AgentCapabilities,
  queue: [
    { id: "q1" as QueueItemId, input: { text: "one" } },
    { id: "q2" as QueueItemId, input: { text: "two" } },
  ],
  thread: {
    id: T,
    projectId: "p" as ProjectId,
    title: "t",
    userNamed: false,
    model: { agent: "claude", model: "opus" },
    mode: "default",
    checkout: { kind: "main", path: "/" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 0,
    lastActivityAt: 0,
  },
};

const fakeApi = () => {
  const ops = {
    queueEdit: vi.fn(async () => {}),
    queueReorder: vi.fn(async () => {}),
    queueRemove: vi.fn(async () => {}),
    queueSteer: vi.fn(async () => {}),
  };
  return { api: { ...ops, served: servedAllBut() } as unknown as Api, ops };
};

const seed = (patch: Partial<ThreadSummary> = {}) =>
  useThreadsStore
    .getState()
    .applyEvent({ type: "threads.snapshot", threads: [{ ...summary, ...patch }] });

const renderQueue = (api: Api) =>
  renderInRouter(
    <ApiProvider api={api}>
      <QueueList threadId={T} />
    </ApiProvider>,
  );

const itemTexts = () => screen.getAllByTestId("queue-item").map((li) => li.textContent);

const steerOf = (index: number) =>
  within(screen.getAllByTestId("queue-item")[index]!).getByTestId("queue-steer");

beforeEach(() => seed());
afterEach(cleanup);

describe("QueueList", () => {
  it("on a thread that waits for its machine, lists what waits after the first and sends none now", async () => {
    seed({
      status: "cold",
      queue: [
        { id: "q1" as QueueItemId, input: { text: "one" } },
        { id: "q2" as QueueItemId, input: { text: "two" } },
        { id: "q3" as QueueItemId, input: { text: "three" } },
      ],
      thread: { ...summary.thread, awaitingMachine: { since: 1 } },
    });
    await renderQueue(fakeApi().api);
    // The first is drawn in the conversation as the person's message.
    expect(itemTexts()).toEqual(["two", "three"]);
    expect(screen.getByTestId("queue").textContent).toContain("Queued · waits for the machine");
    expect(screen.queryByTestId("queue-steer")).toBeNull();
    const first = within(screen.getAllByTestId("queue-item")[0]!);
    expect(first.getByRole("button", { name: "Move up" }).hasAttribute("disabled")).toBe(true);
    expect(first.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("shows no queue for a waiting thread whose only message is the one in the conversation", async () => {
    seed({
      status: "cold",
      queue: [{ id: "q1" as QueueItemId, input: { text: "one" } }],
      thread: { ...summary.thread, awaitingMachine: { since: 1 } },
    });
    await renderQueue(fakeApi().api);
    expect(screen.queryByTestId("queue")).toBeNull();
  });

  it("renders nothing when the queue is empty", async () => {
    useThreadsStore.getState().applyEvent({ type: "thread.queue", threadId: T, queue: [] });
    await renderQueue(fakeApi().api);
    expect(screen.queryByTestId("queue")).toBeNull();
  });

  it("removes an item", async () => {
    const { api, ops } = fakeApi();
    await renderQueue(api);
    fireEvent.click(
      within(screen.getAllByTestId("queue-item")[0]!).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(itemTexts()).toEqual(["two"]));
    expect(ops.queueRemove).toHaveBeenCalledWith(T, "q1");
  });

  it("moves an item down", async () => {
    const { api, ops } = fakeApi();
    await renderQueue(api);
    fireEvent.click(
      within(screen.getAllByTestId("queue-item")[0]!).getByRole("button", { name: "Move down" }),
    );
    await waitFor(() => expect(itemTexts()).toEqual(["two", "one"]));
    expect(ops.queueReorder).toHaveBeenCalledWith(T, ["q2", "q1"]);
  });

  it("edits an item inline", async () => {
    const { api, ops } = fakeApi();
    await renderQueue(api);
    fireEvent.click(
      within(screen.getAllByTestId("queue-item")[1]!).getByRole("button", { name: "Edit" }),
    );
    fireEvent.change(screen.getByLabelText("Edit queued message"), { target: { value: "deux" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(itemTexts()[1]).toContain("deux"));
    expect(ops.queueEdit).toHaveBeenCalledWith(T, "q2", { text: "deux" });
  });

  it("steers an item into the running turn and takes it off the list", async () => {
    const { api, ops } = fakeApi();
    await renderQueue(api);
    fireEvent.click(
      within(screen.getAllByTestId("queue-item")[1]!).getByRole("button", { name: STEER_LABEL }),
    );
    await waitFor(() => expect(itemTexts()).toEqual(["one"]));
    expect(ops.queueSteer).toHaveBeenCalledWith(T, "q2");
  });

  it("puts a rejected steer back on the list", async () => {
    const { api, ops } = fakeApi();
    const refused = new Error("InvalidState");
    ops.queueSteer.mockRejectedValueOnce(refused);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    await renderQueue(api);
    fireEvent.click(steerOf(0));
    await waitFor(() => expect(itemTexts()).toEqual(["one", "two"]));
    await waitFor(() => expect(logged).toHaveBeenCalledExactlyOnceWith("queue", refused));
  });

  it("says why a steer was refused, until the next press or the turn's end", async () => {
    const { api, ops } = fakeApi();
    ops.queueSteer.mockRejectedValueOnce(new Error("the agent couldn't take it mid-turn"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    await renderQueue(api);
    fireEvent.click(steerOf(0));
    const said = await screen.findByRole("alert");
    expect(said.textContent).toBe("Couldn't steer: the agent couldn't take it mid-turn");
    fireEvent.click(steerOf(0));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("still says it when the message left the queue with nothing else on it", async () => {
    seed({ queue: [summary.queue[0]!] });
    const { api, ops } = fakeApi();
    ops.queueSteer.mockImplementationOnce(async () => {
      useThreadsStore.getState().setQueue(T, []);
      throw new Error("it may still act on it");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    await renderQueue(api);
    fireEvent.click(steerOf(0));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't steer: it may still act on it",
    );
    expect(screen.queryAllByTestId("queue-item")).toEqual([]);
    act(() => seed({ status: "idle", queue: [] }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("says nothing of a steer refused once its turn is over, or after a newer press", async () => {
    const { api, ops } = fakeApi();
    const refusals: Array<(error: Error) => void> = [];
    ops.queueSteer.mockImplementation(
      () => new Promise((_resolve, reject) => refusals.push(reject)),
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    await renderQueue(api);
    fireEvent.click(steerOf(0));
    act(() => seed({ status: "idle", queue: [] }));
    await act(async () => refusals[0]!(new Error("too late")));
    expect(logged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();

    act(() => seed({ status: "running" }));
    fireEvent.click(steerOf(0));
    fireEvent.click(
      within(screen.getAllByTestId("queue-item")[0]!).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(ops.queueRemove).toHaveBeenCalled());
    await act(async () => refusals[1]!(new Error("overtaken")));
    expect(logged).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends an item now when no turn is running, whatever the agent can steer", async () => {
    seed({ status: "idle", capabilities: { steer: false } as AgentCapabilities });
    const { api, ops } = fakeApi();
    await renderQueue(api);
    expect(steerOf(0).getAttribute("aria-label")).toBe(SEND_NOW_LABEL);
    fireEvent.click(steerOf(0));
    await waitFor(() => expect(itemTexts()).toEqual(["two"]));
    expect(ops.queueSteer).toHaveBeenCalledWith(T, "q1");
    expect(steerBlocked("cold", true, "claude")).toBeUndefined();
    expect(steerBlocked("error", true, "claude")).toBeUndefined();
  });

  it("disables Steer, saying why, unless the thread is running an agent that can steer", async () => {
    seed({ status: "starting" });
    const { api, ops } = fakeApi();
    await renderQueue(api);
    expect(steerOf(0).getAttribute("aria-label")).toBe(
      "Steer now (No turn is running to steer into)",
    );
    fireEvent.click(steerOf(0));
    expect(ops.queueSteer).not.toHaveBeenCalled();

    cleanup();
    seed({ capabilities: { steer: false } as AgentCapabilities });
    await renderQueue(fakeApi().api);
    expect(steerOf(1).getAttribute("aria-label")).toContain("can't take a message mid-turn");
    expect(steerOf(1).getAttribute("aria-disabled")).toBe("true");

    expect(steerBlocked("running", true, "claude")).toBeUndefined();
    // A turn at a card takes the steer: the agent reads it with the card's answer.
    expect(steerBlocked("needsApproval", true, "claude")).toBeUndefined();
    expect(steerBlocked("needsInput", true, "codex")).toBeUndefined();
    expect(steerBlocked("needsApproval", false, "claude")).toContain(
      "can't take a message mid-turn",
    );

    // Only the user's own words go past a card: another thread's or Gram's waits, greyed, saying so.
    expect(pastCardBlocked("needsApproval", { text: "mine", author: "user" })).toBeUndefined();
    expect(pastCardBlocked("running", { text: "theirs" })).toBeUndefined();
    for (const input of [
      { text: "theirs", origin: { threadId: "t-orch" as ThreadId, title: "Orch", depth: 1 } },
      { text: "CI passed", author: "server" as const },
      { text: "no author" },
    ]) {
      expect(pastCardBlocked("needsInput", input)).toBe(
        "Only your own message goes in past a card: this one waits for the turn to end",
      );
    }

    cleanup();
    seed({
      status: "needsApproval",
      queue: [
        { id: "q1" as QueueItemId, input: { text: "mine", author: "user" } },
        {
          id: "q2" as QueueItemId,
          input: {
            text: "From the orchestrator",
            origin: { threadId: "t-orch" as ThreadId, title: "Orch", depth: 1 },
          },
        },
      ],
    });
    const atCard = fakeApi();
    await renderQueue(atCard.api);
    expect(steerOf(1).getAttribute("aria-disabled")).toBe("true");
    expect(steerOf(1).getAttribute("aria-label")).toContain("Only your own message goes in");
    fireEvent.click(steerOf(1));
    expect(atCard.ops.queueSteer).not.toHaveBeenCalled();
    expect(steerOf(0).getAttribute("aria-label")).toBe(STEER_AT_CARD_LABEL);
    fireEvent.click(steerOf(0));
    expect(atCard.ops.queueSteer).toHaveBeenCalledTimes(1);
  });

  it("says which thread queued a message and why, and nothing on the user's own", async () => {
    seed({
      queue: [
        { id: "q1" as QueueItemId, input: { text: "mine" } },
        {
          id: "q2" as QueueItemId,
          input: {
            text: "The API is v2.",
            origin: {
              threadId: "t-orch" as ThreadId,
              title: "Orchestrator · api",
              depth: 1,
              role: "orchestrator",
              mode: "queue",
            },
          },
        },
        {
          id: "q3" as QueueItemId,
          input: {
            text: "Stop and rebase.",
            origin: {
              threadId: "t-orch" as ThreadId,
              title: "Orchestrator · api",
              depth: 1,
              mode: "steer",
            },
          },
        },
        {
          id: "q4" as QueueItemId,
          input: {
            text: "hi",
            origin: { threadId: "t-p" as ThreadId, title: "Planner", depth: 1 },
          },
        },
      ],
    });
    await renderQueue(fakeApi().api);
    const [mine, context, fallback, plain] = screen.getAllByTestId("queue-item");
    expect(within(mine!).queryByTestId("queue-origin")).toBeNull();
    expect(within(context!).getByTestId("queue-origin").textContent).toBe(
      "FromOrchestrator · api· queued as context",
    );
    expect(within(context!).getByRole("link").getAttribute("href")).toBe("/t/t-orch");
    expect(within(fallback!).getByTestId("queue-origin").textContent).toContain(
      "queued, as it couldn't be steered",
    );
    expect(within(plain!).getByTestId("queue-origin").textContent).toBe("FromPlanner");
  });

  it("marks a queued item that carries attachments", async () => {
    seed({
      queue: [
        {
          id: "q1" as QueueItemId,
          input: { text: "look", attachments: [{ path: "/tmp/shot.png" }] },
        },
      ],
    });
    await renderQueue(fakeApi().api);
    expect(screen.getByLabelText("1 attachment")).toBeTruthy();
  });
});
