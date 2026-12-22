// @vitest-environment happy-dom
import type { GramUIMessage, ThreadId, ToolCallRef, ToolOutputEvent } from "@gram/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { createChannel } from "@/api/channel";
import { renderWithApi } from "@/panels/test-utils";

import { OutputSourceContext } from "./deferred-output";
import { FindBar } from "./find-bar";
import type { AnyToolPart } from "./parts";
import { ToolCard } from "./tool-cards";
import { forgetOutputs } from "./tool-outputs";

const T = "t1" as ThreadId;

afterEach(() => {
  cleanup();
  forgetOutputs();
});

const shell = (stdout: string, more = {}) => ({ stdout, stderr: "", interrupted: false, ...more });
const ended = {
  type: "dynamic-tool",
  toolName: "Bash",
  toolCallId: "c1",
  state: "output-available",
  input: { command: "bun test" },
  output: shell("", { exitCode: 1 }),
  outputDeferred: true,
} as unknown as AnyToolPart;
const running = {
  ...ended,
  output: shell(""),
  preliminary: true,
} as unknown as AnyToolPart;

const answer = (stdout: string) =>
  vi.fn(async (_: ThreadId, calls: readonly ToolCallRef[]) =>
    calls.map((call) => ({ ...call, output: shell(stdout, { exitCode: 1 }) })),
  );

const watchNothing = (_: ThreadId, __: ToolCallRef, signal: AbortSignal) => {
  const channel = createChannel<ToolOutputEvent>(signal, () => {});
  channel.close();
  return channel;
};

function Row({ parts }: { parts: readonly AnyToolPart[] }) {
  const [at, setAt] = useState(0);
  return (
    <OutputSourceContext value={{ threadId: T, messageId: "m1" }}>
      <button type="button" onClick={() => setAt(at + 1)}>
        Next
      </button>
      <ToolCard
        part={parts[at]!}
        subagents={new Map()}
        subagentUsage={new Map()}
        streamingIds={new Set()}
        renderSubagent={() => null}
      />
    </OutputSourceContext>
  );
}
const toggle = () =>
  fireEvent.click(screen.getByTestId("tool-card").querySelector<HTMLElement>("button")!);

it("reads a call's output when its row opens, and once", async () => {
  const toolOutputs = answer("3 failed");
  renderWithApi(<Row parts={[ended]} />, { toolOutputs });
  expect(toolOutputs).not.toHaveBeenCalled();

  toggle();
  expect(await screen.findByText(/3 failed/)).toBeTruthy();
  expect(toolOutputs).toHaveBeenCalledWith(T, [{ messageId: "m1", toolCallId: "c1" }]);

  toggle();
  toggle();
  expect(screen.getByText(/3 failed/)).toBeTruthy();
  expect(toolOutputs).toHaveBeenCalledTimes(1);
});

it("says when the output can't be read, and tries again", async () => {
  const toolOutputs = answer("3 failed");
  toolOutputs.mockRejectedValueOnce(new Error("gone"));
  renderWithApi(<Row parts={[ended]} />, { toolOutputs });
  toggle();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/3 failed/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says so when the server no longer has the output", async () => {
  const gone = vi.fn(async (_: ThreadId, calls: readonly ToolCallRef[]) =>
    calls.map((call) => ({ ...call })),
  );
  renderWithApi(<Row parts={[ended]} />, { toolOutputs: gone });
  toggle();
  expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load the output.");
});

it("says so when a running command's output is gone", async () => {
  renderWithApi(<Row parts={[running]} />, { watchToolOutput: watchNothing });
  toggle();
  expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load the output.");
});

it("follows a running command only while its row is open, then shows what it returned", async () => {
  const signals: AbortSignal[] = [];
  const channels: Array<ReturnType<typeof createChannel<ToolOutputEvent>>> = [];
  const watchToolOutput = (_: ThreadId, __: ToolCallRef, signal: AbortSignal) => {
    signals.push(signal);
    const channel = createChannel<ToolOutputEvent>(signal, () => {});
    channels.push(channel);
    return channel;
  };
  const gate = Promise.withResolvers<void>();
  const read = answer("one two done");
  const toolOutputs = vi.fn(async (threadId: ThreadId, calls: readonly ToolCallRef[]) => {
    await gate.promise;
    return read(threadId, calls);
  });
  renderWithApi(<Row parts={[running, ended]} />, { watchToolOutput, toolOutputs });
  expect(signals).toHaveLength(0);

  toggle();
  channels[0]!.push({ type: "whole", output: shell("one") });
  channels[0]!.push({ type: "append", text: " two", keep: 7 });
  expect(await screen.findByText(/one two/)).toBeTruthy();

  toggle();
  expect(signals[0]!.aborted).toBe(true);
  toggle();
  channels[1]!.push({ type: "whole", output: shell("one two three") });
  expect(await screen.findByText(/one two three/)).toBeTruthy();

  // It ended: what it had printed stays until what it returned is in.
  fireEvent.click(screen.getByText("Next"));
  await waitFor(() => expect(toolOutputs).toHaveBeenCalledTimes(1));
  expect(signals[1]!.aborted).toBe(true);
  expect(screen.getByText(/one two three/)).toBeTruthy();
  gate.resolve();
  expect(await screen.findByText(/one two done/)).toBeTruthy();
});

it("finds words in output the feed left out, and counts nothing until it is read", async () => {
  const gate = Promise.withResolvers<void>();
  const read = answer("flaky.test.ts: flaky");
  const toolOutputs = vi.fn(async (threadId: ThreadId, calls: readonly ToolCallRef[]) => {
    await gate.promise;
    return read(threadId, calls);
  });
  const messages = [
    { id: "m0", role: "user", parts: [{ type: "text", text: "Why is it flaky?" }] },
    { id: "m1", role: "assistant", parts: [ended] },
  ] as unknown as GramUIMessage[];
  renderWithApi(
    <FindBar
      threadId={T}
      messages={messages}
      earlier={false}
      getScroller={() => document.createElement("div")}
      onReveal={() => {}}
      onClose={() => {}}
    />,
    { toolOutputs },
  );
  expect(toolOutputs).not.toHaveBeenCalled();
  const input = screen.getByLabelText("Find in thread");
  fireEvent.change(input, { target: { value: "flaky" } });
  expect(screen.getByTestId("find-status").textContent).toBe("Searching…");
  gate.resolve();
  expect(await screen.findByText("3 of 3")).toBeTruthy();
  expect(screen.getByTestId("find-in-tool")).toBeTruthy();

  fireEvent.change(input, { target: { value: "flaky.test" } });
  expect(screen.getByTestId("find-status").textContent).toBe("1 of 1");
  expect(toolOutputs).toHaveBeenCalledTimes(1);
});
