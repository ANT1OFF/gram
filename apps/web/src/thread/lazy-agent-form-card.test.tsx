// @vitest-environment happy-dom
import type { PendingRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import { lazyPart } from "@/lib/lazy-part";

import { AgentFormSource } from "./lazy-agent-form-card";
import { RequestCards } from "./request-cards";

const T = "t1" as ThreadId;

const approval: PendingRequest = {
  kind: "approval",
  id: "a1" as RequestId,
  toolName: "Bash",
  displayName: "Bash",
  input: { command: "ls" },
  suggestions: [],
};

const STEP = "Send these answers to Agent, or decline its form?";

const question: PendingRequest = {
  kind: "question",
  id: "q1" as RequestId,
  personOnly: true,
  questions: [
    { question: "Which port?", header: "Port", options: [], multiSelect: false },
    {
      question: STEP,
      header: "Send?",
      multiSelect: false,
      options: [
        { label: "Send", description: "" },
        { label: "Decline", description: "" },
      ],
    },
  ],
};

const plain: PendingRequest = {
  kind: "question",
  id: "q2" as RequestId,
  questions: [{ question: "Which colour?", header: "Colour", options: [], multiSelect: false }],
};

/** The agent form card's code from a chunk that fails to load until `fails` is cleared. */
const chunk = () => {
  const state = { fails: false, loads: 0 };
  const part = lazyPart(() => {
    state.loads += 1;
    return state.fails
      ? Promise.reject(new Error("Failed to fetch dynamically imported module"))
      : import("./agent-form-card");
  });
  return { state, part };
};

const cards = (
  part: ReturnType<typeof chunk>["part"],
  requests: readonly PendingRequest[],
  respond = vi.fn(async () => {}),
): ReactNode => (
  <ApiProvider api={{ respond } as unknown as Api}>
    <AgentFormSource value={part}>
      <RequestCards threadId={T} requests={requests} focused />
    </AgentFormSource>
  </ApiProvider>
);

afterEach(cleanup);

describe("an agent form card whose code fails to load", () => {
  it("says so in its own place, leaves the cards beside it usable, and loads on Try again", async () => {
    const { state, part } = chunk();
    state.fails = true;
    const respond = vi.fn(async () => {});
    render(cards(part, [approval, question, plain], respond));
    const unloaded = await screen.findByTestId("agent-form-unloaded");
    expect(unloaded.dataset["requestId"]).toBe("q1");
    expect(screen.queryByTestId("agent-form-content")).toBeNull();
    expect(screen.getByText("Which colour?")).toBeTruthy();

    fireEvent.click(screen.getByTestId("approval-allow"));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(T, "a1", expect.objectContaining({ kind: "approval" })),
    );
    expect(respond).not.toHaveBeenCalledWith(T, "q1", expect.anything());

    state.fails = false;
    fireEvent.click(screen.getByTestId("agent-form-retry"));
    expect(await screen.findByTestId("agent-form-content")).toBeTruthy();
    expect(screen.queryByTestId("agent-form-unloaded")).toBeNull();
    expect(screen.getByText("Which port?")).toBeTruthy();
  });
});

describe("the agent form card's code", () => {
  it("loads as the thread opens, so a form asked later shows at once", async () => {
    const { state, part } = chunk();
    const { rerender } = render(cards(part, []));
    await vi.waitFor(() => expect(part.current()).toBeDefined());
    rerender(cards(part, [question]));
    expect(screen.getByTestId("agent-form-content")).toBeTruthy();
    expect(state.loads).toBe(1);
  });
});
