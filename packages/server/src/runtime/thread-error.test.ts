import { describe, expect, it } from "@effect/vitest";

import { AgentUnavailable, KEPT_WORK_GONE_CODE } from "@gram/contracts";
import { keptWorkGoneError, unavailableError } from "./thread-error.ts";

describe("unavailableError", () => {
  it("tells a model the agent doesn't know from an agent that may start next time", () => {
    const noModel = new AgentUnavailable({
      agent: "grok",
      message: "Grok Build didn't change model: Invalid params: unknown model id",
    });
    expect(unavailableError(noModel, 1)).toEqual({
      kind: "modelUnavailable",
      retryable: false,
      text: `Grok Build couldn't start: ${noModel.message}`,
      at: 1,
    });
    const missing = new AgentUnavailable({ agent: "codex", message: "codex isn't installed." });
    expect(unavailableError(missing, 1)).toMatchObject({ kind: "unknown", retryable: true });
  });
});

describe("keptWorkGoneError", () => {
  const reason = "Its saved work is gone from the remote.";
  it("marks a session its machine holds off for saved work that is gone, and nothing else", () => {
    const held = new AgentUnavailable({
      agent: "claude",
      reason: "startup-failed",
      message: reason,
    });
    // Before, the thread said its folder no longer exists, and offered no way out.
    expect(keptWorkGoneError(held, reason, 5)).toEqual({
      kind: "unknown",
      retryable: false,
      code: KEPT_WORK_GONE_CODE,
      text: reason,
      at: 5,
    });
    const other = new AgentUnavailable({ agent: "claude", message: "Its folder isn't there." });
    expect(keptWorkGoneError(other, reason, 5)).toBeUndefined();
  });
});
