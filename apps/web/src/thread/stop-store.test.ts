import { ThreadId } from "@gram/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useThreadsStore } from "@/stores/threads";

import { stopTurn, useStopStore } from "./stop-store";

const thread = ThreadId.make("thread-stop");

describe("a person's Stop", () => {
  afterEach(() => useStopStore.setState({ stoppedAt: {} }));

  it("keeps the Stop it made, for its receipt", async () => {
    await stopTurn({ interrupt: async () => undefined }, thread);
    expect(useStopStore.getState().stoppedAt[thread]).toBeTypeOf("number");
  });

  it("leaves no receipt for a refused Stop, and tells the person why", async () => {
    const applyEvent = vi.spyOn(useThreadsStore.getState(), "applyEvent");
    await stopTurn(
      {
        interrupt: async () => {
          throw new Error("Only people who may use this agent stop it.");
        },
      },
      thread,
    );
    expect(useStopStore.getState().stoppedAt[thread]).toBeUndefined();
    expect(applyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "notify",
        kind: "error",
        body: "Only people who may use this agent stop it.",
      }),
    );
    applyEvent.mockRestore();
  });
});
