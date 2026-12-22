import { describe, expect, it } from "vitest";
import {
  applyToolOutput,
  DEFERRED_TEXT_MIN,
  deferOutputs,
  isOutputDeferred,
  toolOutputEvent,
} from "./deferred-output.ts";
import type { GramUIMessage } from "./ui-message.ts";

const LONG = "x".repeat(DEFERRED_TEXT_MIN + 1);

const message = (part: Record<string, unknown>) =>
  ({
    id: "m1",
    role: "assistant",
    parts: [{ toolCallId: "c1", state: "output-available", input: {}, ...part }],
  }) as unknown as GramUIMessage;

const partOf = (value: GramUIMessage) => value.parts[0] as unknown as Record<string, unknown>;

describe("deferOutputs", () => {
  it.each([
    [
      "a command, but for how it ended",
      {
        type: "dynamic-tool",
        toolName: "Bash",
        output: { stdout: LONG, stderr: "", interrupted: false, exitCode: 1 },
      },
      { stdout: "", stderr: "", interrupted: false, exitCode: 1 },
    ],
    [
      "a search's list, but for its count",
      {
        type: "tool-Glob",
        output: { numFiles: 400, filenames: Array.from({ length: 400 }, (_, i) => `src/${i}.ts`) },
      },
      { numFiles: 400, filenames: [] },
    ],
  ])("leaves out %s", (_, part, kept) => {
    const each = partOf(deferOutputs(message(part)));
    expect(isOutputDeferred(each)).toBe(true);
    expect(each["output"]).toEqual(kept);
  });

  it("keeps the start of a long error, which says what kind it is", () => {
    const each = partOf(
      deferOutputs(
        message({ type: "tool-Bash", state: "output-error", errorText: `Declined ${LONG}` }),
      ),
    );
    expect(isOutputDeferred(each)).toBe(true);
    expect(each["errorText"]).toMatch(/^Declined x+$/);
    expect(String(each["errorText"]).length).toBeLessThan(DEFERRED_TEXT_MIN);
  });

  it.each([
    ["short output", { type: "tool-Bash", output: { stdout: "ok", stderr: "" } }],
    ["an edit's patch", { type: "tool-Edit", output: { originalFile: LONG } }],
    ["a connector's result", { type: "dynamic-tool", toolName: "mcp__a__b", output: LONG }],
    [
      "an image, which its closed row shows",
      {
        type: "tool-Read",
        output: { content: [{ type: "image", data: LONG, mimeType: "image/png" }] },
      },
    ],
  ])("sends %s whole", (_, part) => {
    const whole = message(part);
    expect(deferOutputs(whole)).toBe(whole);
  });
});

const shell = (stdout: string, more = {}) => ({
  stdout,
  stderr: "",
  interrupted: false,
  ...more,
});
const lines = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => `line ${from + i}\n`).join("");
const dots = (n: number) => shell(".".repeat(n).slice(-1_000));
const same = (n: number) => shell("the same line\n".repeat(n).slice(-1_000));

describe("toolOutputEvent", () => {
  it.each([
    ["more text", shell(lines(0, 50)), shell(lines(0, 60)), lines(50, 60)],
    [
      "more text past the tail an agent keeps",
      shell(lines(0, 500).slice(-2_000)),
      shell(lines(0, 510).slice(-2_000)),
      lines(500, 510),
    ],
    ["the first text", shell(""), shell("a"), "a"],
    ["text that shares nothing with what was sent", shell("abc"), shell("xyz"), "xyz"],
  ])("appends %s", (_, before, after, text) => {
    const event = toolOutputEvent(before, after);
    expect(event).toEqual({ type: "append", text, keep: after.stdout.length });
    expect(applyToolOutput(before, event)).toEqual(after);
  });

  it.each([
    ["the first output", undefined, shell("a")],
    ["a field beside the text", shell("a"), shell("ab", { interrupted: true })],
    ["output that isn't a command's", "a", "ab"],
  ])("sends %s whole", (_, before, after) => {
    const event = toolOutputEvent(before, after);
    expect(event.type).toBe("whole");
    expect(applyToolOutput(before, event)).toEqual(after);
  });

  it("gives back repeated text exactly, wherever it overlaps itself", () => {
    expect(applyToolOutput(same(200), toolOutputEvent(same(200), same(203)))).toEqual(same(203));
    for (const [from, to] of [
      [900, 1_300],
      [5_000, 5_100],
    ] as const)
      expect(applyToolOutput(dots(from), toolOutputEvent(dots(from), dots(to)))).toEqual(dots(to));
  });
});
