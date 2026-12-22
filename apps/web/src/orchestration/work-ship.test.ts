// @vitest-environment happy-dom
import type { ThreadId, ThreadSummary, WorkspaceId } from "@gram/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useThreadsStore } from "@/stores/threads";

import { ship, shippedMessage, useShipStore, type ShipItem } from "./work-ship";

// Shipping merges only the commits the person was shown, one at a time, and says what did not go.

const WORKSPACE = "w-1" as WorkspaceId;
const ORCHESTRATOR = "t-orchestrator" as ThreadId;

const summary = (id: string, head: string) =>
  ({
    git: {
      origin: "https://github.com/example/api",
      pr: {
        number: 7,
        url: `https://github.com/example/api/pull/${id}`,
        state: "OPEN",
        isDraft: false,
        checks: "passing",
        headMatches: true,
        headRefOid: head,
      },
    },
    thread: { id },
  }) as unknown as ThreadSummary;

const item = (id: string, head = `${id}-head`): ShipItem => ({
  threadId: id as ThreadId,
  title: `Change ${id}`,
  pr: { pr: summary(id, head).git!.pr!, head, key: `example/api#${id} ${head}` },
  stage: "ship",
});

const api = () => ({
  prMerge: vi.fn().mockResolvedValue(undefined),
  prMergeOptions: vi.fn().mockResolvedValue({ strategies: ["merge", "squash"] }),
  send: vi.fn().mockResolvedValue(undefined),
});

const run = () => useShipStore.getState().runs[WORKSPACE]!;

beforeEach(() => {
  useShipStore.setState({ open: undefined, runs: {} });
  useThreadsStore.setState({
    byId: Object.fromEntries(["1", "2"].map((id) => [id, summary(id, `${id}-head`)])) as never,
  });
});

describe("ship", () => {
  it("merges each at the commit shown, then gives the orchestrator the next step", async () => {
    const calls = api();
    await ship(
      calls as never,
      WORKSPACE,
      [item("1"), item("2")],
      { strategy: "squash", after: " Deploy it. " },
      ORCHESTRATOR,
    );
    expect(calls.prMerge.mock.calls).toEqual([
      ["1", "squash", false, "1-head"],
      ["2", "squash", false, "2-head"],
    ]);
    expect(run()).toMatchObject({
      running: false,
      states: { 1: { at: "merged" }, 2: { at: "merged" } },
    });
    const [to, message] = calls.send.mock.calls[0]!;
    expect(to).toBe(ORCHESTRATOR);
    expect(message.text).toContain("Change 1 (https://github.com/example/api/pull/1)");
    expect(message.text).toMatch(/\n\nDeploy it\.$/);
  });

  it("leaves out one that changed since it was shown, and goes on to the next", async () => {
    const calls = api();
    await ship(
      calls as never,
      WORKSPACE,
      [item("1", "older"), item("2")],
      { after: "Deploy it." },
      ORCHESTRATOR,
    );
    expect(calls.prMerge.mock.calls).toEqual([["2", "merge", false, "2-head"]]);
    expect(run().states["1"]).toMatchObject({
      at: "failed",
      problem: expect.stringContaining("changed since you looked"),
    });
    expect(calls.send.mock.calls[0]![1].text).not.toContain("Change 1");
  });

  it("says nothing to the orchestrator when nothing merged or there is no next step", async () => {
    const refused = api();
    refused.prMerge.mockRejectedValue(new Error("Merge refused"));
    await ship(refused as never, WORKSPACE, [item("1")], { after: "Deploy it." }, ORCHESTRATOR);
    expect(run().states["1"]).toEqual({ at: "failed", problem: "Merge refused" });
    expect(refused.send).not.toHaveBeenCalled();

    const calls = api();
    await ship(calls as never, WORKSPACE, [item("1")], { after: "  " }, ORCHESTRATOR);
    expect(calls.send).not.toHaveBeenCalled();
  });

  it("does not start again while it is under way, and stays under way with its sheet closed", async () => {
    const calls = api();
    let merged = () => {};
    calls.prMerge.mockReturnValueOnce(new Promise<void>((done) => (merged = done)));
    useShipStore.getState().show(WORKSPACE);
    const first = ship(calls as never, WORKSPACE, [item("1")], {}, undefined);
    await ship(calls as never, WORKSPACE, [item("2")], {}, undefined);
    useShipStore.getState().close();
    useShipStore.getState().show(WORKSPACE);
    expect(run().running).toBe(true);
    merged();
    await first;
    expect(calls.prMerge).toHaveBeenCalledTimes(1);
    // Opened again once it is done, it starts clean.
    useShipStore.getState().show(WORKSPACE);
    expect(useShipStore.getState().runs[WORKSPACE]).toBeUndefined();
  });
});

describe("what the orchestrator is told", () => {
  it("counts one or several", () => {
    expect(shippedMessage([item("1")], "")).toMatch(/^I merged this pull request:/);
    expect(shippedMessage([item("1"), item("2")], "")).toMatch(/^I merged these pull requests:/);
  });
});
