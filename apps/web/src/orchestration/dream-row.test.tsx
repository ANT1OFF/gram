// @vitest-environment happy-dom
import type { Dream, DreamId, ThreadId, WorkspaceId } from "@gram/contracts";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { renderInRouter } from "@/panels/test-utils";
import { DreamRow } from "./dream-row";

afterEach(cleanup);

const failed: Dream = {
  id: "dream-failed" as DreamId,
  workspaceId: "synthetic-workspace" as WorkspaceId,
  kind: "dream",
  mode: "review",
  status: "failed",
  failure: "agent_error",
  inputs: { memoryVersion: "0002", threadIds: [], agentSessions: [] },
  model: { agent: "claude", model: "opus" },
  threadId: "t-failed" as ThreadId,
  outputDir: "/synthetic/dream",
  createdAt: 0,
  endedAt: 1,
};

const nextStepOf = async (dream: Dream) => {
  await renderInRouter(
    <DreamRow dream={dream} now={2} running={false} reviewing={false} onReview={vi.fn()} />,
    { api: createMockApi({ speed: 0, persist: false, autoplay: false }) },
  );
  return screen.getByTestId("dream-next-step").textContent;
};

describe("a failed memory update's row", () => {
  it("says what to do, between what it left alone and where to look", async () => {
    const nextStep = "Check that its agent is signed in where it ran, then try again.";
    expect(await nextStepOf({ ...failed, nextStep })).toBe(
      `Memory is unchanged. ${nextStep} Its thread shows what it did.`,
    );
  });

  it("says no more than before when there is nothing to add", async () => {
    expect(await nextStepOf(failed)).toBe("Memory is unchanged. Its thread shows what it did.");
  });
});
