import { describe, expect, it } from "@effect/vitest";
import { shortenedMessage, shortenedOutput } from "./shorten-output.ts";

const long = `${"a".repeat(900)}${"z".repeat(300)}`;
const end = `[Older output removed. It ended:] ${"z".repeat(300)}`;
const messageOf = (...parts: ReadonlyArray<unknown>) => JSON.stringify({ id: "m", parts });
const partsOf = (message: string | undefined): unknown =>
  message === undefined ? undefined : JSON.parse(message).parts;

describe("an old tool output", () => {
  it("keeps its shape, short values and how each long text ended", () => {
    const said = { stdout: long, stderr: "", exitCode: 1, note: null, files: ["a.ts", long] };
    const cut = { stdout: end, stderr: "", exitCode: 1, note: null, files: ["a.ts", end] };
    expect(shortenedOutput(said)).toEqual(cut);
    expect(shortenedOutput(cut)).toEqual(cut);
  });

  it("loses inline pictures, but not a long text that a tool calls data", () => {
    const picture = { type: "image", mimeType: "image/png", data: "iVBORw0K".repeat(200) };
    expect(shortenedOutput([picture, { data: `two words ${long}` }])).toEqual([
      { type: "image", mimeType: "image/png" },
      { data: end },
    ]);
  });

  it("never starts in the middle of a character", () => {
    expect(shortenedOutput(`${"😀".repeat(400)}x`)).toBe(
      `[Older output removed. It ended:] ${"😀".repeat(149)}x`,
    );
  });
});

describe("a message with old tool outputs", () => {
  it("keeps what was written, the inputs, and what cards and reports are drawn from", () => {
    const text = { type: "text", text: long };
    const bash = { type: "tool-Bash", state: "output-available", input: { command: long } };
    const failed = { type: "dynamic-tool", toolName: "Read", state: "output-error" };
    const kept = [
      "mcp__gram__message_user",
      "AskUserQuestion",
      "Task",
      "Agent",
      "Workflow",
      "codex_agent",
    ].map((toolName) => ({ type: "dynamic-tool", toolName, output: long }));
    expect(
      partsOf(
        shortenedMessage(
          messageOf(text, { ...bash, output: long }, { ...failed, errorText: long }, ...kept),
        ),
      ),
    ).toEqual([text, { ...bash, output: end }, { ...failed, errorText: end }, ...kept]);
    expect(shortenedMessage(messageOf(text, ...kept))).toBeUndefined();
  });

  it("is left alone when it can't be read", () => {
    expect(shortenedMessage("{")).toBeUndefined();
    expect(shortenedMessage("[]")).toBeUndefined();
  });
});
