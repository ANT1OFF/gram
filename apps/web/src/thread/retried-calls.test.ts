import type { GramUIMessage, ToolTime } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import type { MessagePart } from "./parts";
import { retriedCalls } from "./retried-calls";
import { runState, turnFolds } from "./tool-group-model";
import { turnTrace } from "./trace-model";

const call = (id: string, input: unknown, errorText?: string, toolName = "mcp__notes__save") =>
  ({
    type: "dynamic-tool",
    toolName,
    toolCallId: id,
    input,
    ...(errorText === undefined
      ? { state: "output-available", output: "saved" }
      : { state: "output-error", errorText }),
  }) as MessagePart;

const save = (key: string, body = "one", revision = 4) => ({
  id: "n1",
  changes: [{ data: { body }, expectedRevision: revision }],
  idempotencyKey: key,
});

const text = (value: string) => ({ type: "text", text: value }) as MessagePart;

const reply = (parts: MessagePart[], toolTimes: Record<string, ToolTime> = {}) =>
  ({
    id: "reply",
    role: "assistant",
    parts,
    metadata: { turnId: "t1", toolTimes, turnEnd: { reason: "completed", at: 60_000 } },
  }) as unknown as GramUIMessage;

describe("retriedCalls", () => {
  it("finds failures whose same request worked later, whatever the try's own key", () => {
    const parts = [
      call("a1", save("k-1"), "This key was used before."),
      call("a2", save("k-2", "one", 5), "The record changed."),
      call("a3", { idempotency_key: "k-3", ...save("k-3", "one", 6) }),
    ];
    expect([...retriedCalls(parts)].toSorted()).toEqual(["a1", "a2"]);
  });

  it("leaves a failure that nothing made good, or only something else did", () => {
    expect(retriedCalls([call("a", save("k-1"), "No.")]).size).toBe(0);
    const other = [call("a", save("k-1"), "No."), call("b", save("k-2", "two"))];
    expect(retriedCalls(other).size).toBe(0);
    const tool = [call("a", save("k"), "No."), call("b", save("k"), undefined, "mcp__notes__add")];
    expect(retriedCalls(tool).size).toBe(0);
    const before = [call("a", save("k-1")), call("b", save("k-2"), "No.")];
    expect(retriedCalls(before).size).toBe(0);
  });

  it("tells what is saved from what belongs to one try", () => {
    const saved = [
      call("a", { data: { timeout: 0 } }, "Too short."),
      call("b", { data: { timeout: 30 } }),
    ];
    expect(retriedCalls(saved).size).toBe(0);
    const limit = [call("a", { id: "n1", timeout: 1 }, "Slow."), call("b", { id: "n1" })];
    expect([...retriedCalls(limit)]).toEqual(["a"]);
  });

  it.each([{ interrupted: true }, { exitCode: 2 }, { exit_code: 1 }, { isError: true }])(
    "doesn't take a second try that came to %j for one that worked",
    (output) => {
      const again = { ...call("b", { command: "make" }), output } as MessagePart;
      expect(retriedCalls([call("a", { command: "make" }, "No."), again]).size).toBe(0);
    },
  );

  it("doesn't take a cancelled call or one without its input for a retried one", () => {
    expect(retriedCalls([call("a", save("k"), "Cancelled"), call("b", save("k"))]).size).toBe(0);
    expect(retriedCalls([call("a", undefined, "No."), call("b", undefined)]).size).toBe(0);
  });
});

describe("a turn with a retried call", () => {
  const parts = [
    call("a1", save("k-1"), "This key was used before."),
    call("a2", save("k-2")),
    call("b1", { id: "n2" }, "Not found."),
    text("Saved."),
  ];
  const times = {
    a1: { startedAt: 1_000, endedAt: 2_000 },
    a2: { startedAt: 3_000, endedAt: 4_000 },
    b1: { startedAt: 5_000, endedAt: 6_000 },
  };

  it("folds the retried call away and keeps the one that never worked in view", () => {
    const fold = turnFolds([reply([text("Saving."), ...parts])], false).get("reply")!;
    expect(fold.row).toMatchObject({ state: "worked", tools: 3, failed: 1 });
    expect([...fold.hidden]).toEqual([0, 1, 2]);
    expect(fold.apart.has(3)).toBe(true);
  });

  it("counts only the call that never worked as failed", () => {
    const run = parts.slice(0, 3) as Parameters<typeof runState>[0];
    expect(runState(run, new Set(), retriedCalls(parts)).failed).toBe(1);
    const trace = turnTrace([reply(parts, times)], new Map(), new Map(), 0, 7_000, 7_000)!;
    expect(trace.failed).toBe(1);
    expect(trace.steps.filter((step) => step.kind === "tool").map((step) => step.tone)).toEqual([
      "retried",
      "done",
      "failed",
    ]);
  });
});
