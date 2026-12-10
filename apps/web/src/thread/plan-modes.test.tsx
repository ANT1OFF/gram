// @vitest-environment happy-dom
import type { PendingRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import { useThreadsStore } from "@/stores/threads";

import { PlanCard } from "./request-cards";

const T = "t-copilot" as ThreadId;

const plan: Extract<PendingRequest, { kind: "plan" }> = {
  kind: "plan",
  id: "r-plan" as RequestId,
  plan: "1. Write the file",
};

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
});

const onAgent = (agent: string) =>
  useThreadsStore.setState({ byId: { [T]: { thread: { model: { agent } } } } as never });

const approving = () => {
  const respond = vi.fn(async () => {});
  render(
    <ApiProvider api={{ respond } as unknown as Api}>
      <PlanCard threadId={T} request={plan} />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Approve…" }));
  return respond;
};

const offered = () => screen.getAllByRole("radio").map((radio) => radio.firstChild?.textContent);

describe("the plan card's modes", () => {
  it("offers a GitHub Copilot plan no Auto, which Copilot doesn't run", async () => {
    onAgent("copilot");
    const respond = approving();
    expect(offered()).toEqual(["Accept edits", "Ask", "Bypass"]);
    fireEvent.click(screen.getByRole("button", { name: "Start in Accept edits" }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledWith(T, "r-plan", {
        kind: "plan",
        decision: "approve",
        mode: "acceptEdits",
      }),
    );
  });

  it("offers Auto to an agent that runs it", () => {
    onAgent("claude");
    approving();
    expect(offered()).toEqual(["Accept edits", "Auto", "Ask", "Bypass"]);
  });
});
