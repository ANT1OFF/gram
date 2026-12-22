// @vitest-environment happy-dom
import { InvalidState, type ThreadId, type ThreadSummary } from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { renderInRouter } from "@/panels/test-utils";
import { useThreadsStore } from "@/stores/threads";

import { useCompanionDrafts } from "./companion-drafts";
import { Say } from "./companion-say";
import { useCompanionSetupReady } from "./companion-setup-storage";

const THREAD = "t-say" as ThreadId;

const summary = {
  status: "running",
  thread: { id: THREAD, createdAt: 1, checkout: { path: "/work/repo" } },
} as unknown as ThreadSummary;

const setup = async (failure: Error) => {
  useCompanionSetupReady.setState({ ready: true });
  useThreadsStore.setState({ byId: { [THREAD]: summary }, ready: true });
  const api = createMockApi({ speed: 0, autoplay: false, agents: ["claude"], persist: false });
  const steer = vi.spyOn(api, "steer").mockRejectedValue(failure);
  await renderInRouter(<Say summary={summary} />, { api, path: "/" });
  const box = screen.getByRole<HTMLTextAreaElement>("textbox");
  fireEvent.change(box, { target: { value: "use vitest" } });
  await act(async () => {
    fireEvent.keyDown(box, { key: "Enter" });
  });
  await waitFor(() => expect(steer).toHaveBeenCalledOnce());
  return box;
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useCompanionDrafts.setState({ drafts: {} });
  useCompanionSetupReady.setState(useCompanionSetupReady.getInitialState());
  useThreadsStore.setState({ byId: {}, ready: false });
});

describe("a steer from the companion that fails", () => {
  it("leaves the box empty when Gram kept the message, saying where it is", async () => {
    const box = await setup(new InvalidState({ message: "It's queued.", kept: "queue" }));
    expect((await screen.findByTestId("companion-say-note")).textContent).toBe("It's queued.");
    expect(box.value).toBe("");
  });

  it("puts the words back when Gram kept nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const box = await setup(new InvalidState({ message: "nothing to steer" }));
    expect((await screen.findByTestId("companion-say-note")).textContent).toBe(
      "Not sent: nothing to steer",
    );
    expect(box.value).toBe("use vitest");
  });
});
