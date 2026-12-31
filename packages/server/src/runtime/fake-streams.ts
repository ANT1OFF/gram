import { type AgentEvent, type GramUIMessageChunk, MessageId } from "@gram/contracts";
import { randomUUID } from "node:crypto";

/** A prompt that asks for a streamed reply, and how many words it has. */
export const STREAM = /\/stream\{(\d+)\}/;
const STREAM_DELTA_WORDS = 4;
/** The pause between a streamed reply's deltas. */
export const STREAM_DELTA_GAP = "20 millis";
const STREAM_WORDS =
  "thread worker review branch merge commit plan step check result table render scroll state queue".split(
    " ",
  );

/** A markdown reply of `words` words, cut as a model streams it. */
export const streamDeltas = (words: number): ReadonlyArray<string> => {
  if (words <= 0) return ["stream done."];
  const deltas: string[] = [];
  for (let at = 0; at < words; at += STREAM_DELTA_WORDS) {
    const some = Array.from(
      { length: Math.min(STREAM_DELTA_WORDS, words - at) },
      (_, i) => STREAM_WORDS[(at + i) % STREAM_WORDS.length]!,
    ).join(" ");
    const block = Math.floor(at / 48);
    const start = at % 48 === 0;
    const prefix = !start
      ? " "
      : block % 6 === 3
        ? "\n\n```ts\nconst "
        : block % 6 === 4
          ? "\n```\n\n- "
          : block % 3 === 1
            ? "\n\n- "
            : "\n\n";
    deltas.push(prefix + some);
  }
  const open = Math.floor(Math.max(0, words - 1) / 48) % 6 === 3;
  deltas.push(`${open ? "\n```" : ""}\n\nstream done.`);
  return deltas;
};

/** A prompt that asks for a fake command, and how many lines it prints. */
export const COMMAND = /\/command\{(\d+)\}/;
/** The pause between a fake command's lines. */
export const COMMAND_LINE_GAP = "10 millis";

/** A turn that runs one command printing `lines` lines, each event with all it printed so far. */
export const commandSteps = (lines: number): ReadonlyArray<AgentEvent> => {
  const messageId = MessageId.make(`command-${randomUUID()}`);
  const toolCallId = `call-${randomUUID()}`;
  const flags = { toolCallId, providerExecuted: true, dynamic: true } as const;
  const chunk = (value: GramUIMessageChunk): AgentEvent => ({
    type: "chunk",
    messageId,
    chunk: value,
  });
  const printed = Array.from(
    { length: lines },
    (_, i) => `  ✓ src/retry.test.ts > case ${i + 1} of ${lines} keeps the last result\n`,
  );
  let text = "";
  return [
    chunk({ type: "start", messageId }),
    chunk({
      type: "tool-input-available",
      toolName: "Bash",
      input: { command: `print ${lines} lines` },
      ...flags,
    }),
    ...printed.map((line) => {
      text = (text + line).slice(-64_000);
      return chunk({
        type: "tool-output-available",
        output: { stdout: text, stderr: "", interrupted: false },
        preliminary: true,
        ...flags,
      });
    }),
    chunk({
      type: "tool-output-available",
      output: { stdout: printed.join(""), stderr: "", interrupted: false, exitCode: 0 },
      ...flags,
    }),
    chunk({ type: "finish" }),
    { type: "turnEnd", reason: "completed" },
    { type: "status", status: "idle" },
  ];
};

/**
 * A prompt that asks for a turn as a working agent's: how many tool calls, the milliseconds from
 * one to the next, and the bytes each prints.
 */
export const WORK = /\/work\{(\d+),(\d+),(\d+)\}/;
const WORK_DELTA_MS = 50;

/** Each step says some words as a model streams them, then runs one tool. Each event with its wait. */
export const workSteps = (
  steps: number,
  gapMs: number,
  bytes: number,
): ReadonlyArray<{ readonly event: AgentEvent; readonly waitMs: number }> => {
  const messageId = MessageId.make(`work-${randomUUID()}`);
  const events: Array<{ event: AgentEvent; waitMs: number }> = [];
  const add = (event: AgentEvent, waitMs = 0) => events.push({ event, waitMs });
  const chunk = (value: GramUIMessageChunk, waitMs = 0) =>
    add({ type: "chunk", messageId, chunk: value }, waitMs);
  const deltas = streamDeltas(80);
  const line = "  ✓ src/retry.test.ts > keeps the last result of every attempt it made\n";
  const printed = line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes);
  chunk({ type: "start", messageId });
  for (let step = 0; step < steps; step++) {
    const id = `t${step}`;
    chunk({ type: "text-start", id });
    for (const delta of deltas) chunk({ type: "text-delta", id, delta }, WORK_DELTA_MS);
    chunk({ type: "text-end", id });
    const toolCallId = `toolu_${randomUUID()}`;
    const call = { toolCallId, providerExecuted: true } as const;
    chunk({ type: "tool-input-start", toolName: "Bash", ...call });
    chunk(
      {
        type: "tool-input-available",
        toolName: "Bash",
        input: { command: `bun run test part-${step}`, description: "Run the tests" },
        ...call,
      },
      Math.max(0, gapMs - deltas.length * WORK_DELTA_MS),
    );
    chunk({ type: "tool-output-available", output: printed, ...call });
  }
  chunk({ type: "finish" });
  add({
    type: "usage",
    tokens: { inputTokens: steps * 1000, outputTokens: steps * 100 },
    costUsd: 0,
  });
  add({ type: "turnEnd", reason: "completed" });
  add({ type: "status", status: "idle" });
  return events;
};
