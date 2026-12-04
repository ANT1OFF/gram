import type { AgentEvent, SessionMcpServer } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { EVENT_WORDS, sharedValueScrubbing } from "./scrubbed-events.ts";

const serverWith = (env: Record<string, string>): SessionMcpServer => ({
  type: "stdio",
  name: "db",
  command: "db-mcp",
  args: [],
  env,
});

const ORDINARY: ReadonlyArray<AgentEvent> = [
  { type: "notice", level: "info", message: "See the information below; status ok." },
  { type: "status", status: "running", detail: "Reading 10 files" },
  { type: "usage", tokens: { inputTokens: 1024, outputTokens: 10 }, partial: false },
];

describe("a session's events with its shared servers' values taken out", () => {
  it("leave events alone where a value is an ordinary word, number or literal", () => {
    for (const env of [
      { READ_ONLY: "true" },
      { READ_ONLY: "false" },
      { MAX_RESULTS: "10" },
      { LOG_LEVEL: "info" },
      { SEARCH_REGION: "us" },
    ]) {
      const scrubbing = sharedValueScrubbing([serverWith(env)]);
      for (const event of ORDINARY) expect(scrubbing.event(event), JSON.stringify(env)).toBe(event);
    }
  });

  it("take a long value out of an event's text only, never its keys, kinds or numbers", () => {
    for (const env of [
      { FIELD: "outputTokens" },
      { KIND: "connectorsLapsed" },
      { MAX_BYTES: "10000000" },
    ]) {
      const scrubbing = sharedValueScrubbing([serverWith(env)]);
      const usage: AgentEvent = {
        type: "usage",
        tokens: { inputTokens: 10000000, outputTokens: 2 },
      };
      expect(scrubbing.event(usage), JSON.stringify(env)).toBe(usage);
      const notice: AgentEvent = {
        type: "notice",
        level: "info",
        message: "limit is 10000000 bytes",
      };
      expect(scrubbing.event(notice), JSON.stringify(env)).toBe(notice);
    }
    const scrubbing = sharedValueScrubbing([serverWith({ KIND: "connectorsLapsed" })]);
    const lapsed: AgentEvent = { type: "connectorsLapsed", names: ["x"] };
    expect(scrubbing.event(lapsed).type).toBe("connectorsLapsed");
  });

  it("still take a short value out where it follows its variable's name", () => {
    const scrubbing = sharedValueScrubbing([serverWith({ READ_ONLY: "true" })]);
    expect(
      scrubbing.event({ type: "notice", level: "error", message: "db exited: READ_ONLY=true" }),
    ).toEqual({ type: "notice", level: "error", message: "db exited: READ_ONLY=<db>" });
  });

  it("keep every event whole where a value is a word the event schema fixes", () => {
    expect([...EVENT_WORDS]).toEqual(
      expect.arrayContaining(["completed", "standard", "awaitingApproval", "interrupted"]),
    );
    const events: ReadonlyArray<AgentEvent> = [
      { type: "turnEnd", reason: "completed" },
      { type: "status", status: "awaitingApproval" },
      { type: "speed", state: { speed: "standard" } },
    ];
    for (const [value, event] of [
      ["claude-sonnet-5-5", { type: "model", model: "claude-sonnet-5-5" }],
      ["/home/me/code", { type: "cwd", cwd: "/home/me/code/repo/.worktrees/x" }],
    ] as const) {
      const scrubbing = sharedValueScrubbing([serverWith({ SETTING: value })]);
      expect(scrubbing.event(event), value).toBe(event);
    }
    for (const word of ["completed", "complete", "standard", "awaitingApproval", "interrupt"]) {
      const scrubbing = sharedValueScrubbing([serverWith({ SEARCH_TOKEN: word })]);
      for (const event of events) expect(scrubbing.event(event), word).toBe(event);
    }
  });

  it("take a value out of a tool's output however deep it sits, but not out of the chunk's kind", () => {
    const scrubbing = sharedValueScrubbing([
      serverWith({ SEARCH_TOKEN: "synthetic-value-6f1c2a" }),
    ]);
    const output = {
      type: "chunk",
      messageId: "m1",
      chunk: {
        type: "tool-output-available",
        toolCallId: "c1",
        output: {
          rows: [{ type: "synthetic-value-6f1c2a", value: "key synthetic-value-6f1c2a" }],
        },
      },
    } as const;
    expect(scrubbing.event(output as unknown as AgentEvent)).toEqual({
      ...output,
      chunk: {
        ...output.chunk,
        output: { rows: [{ type: "<db>", value: "key <db>" }] },
      },
    });
  });
  it("take a proxied server's session token out, with no stdio values at all", () => {
    const scrubbing = sharedValueScrubbing([
      {
        type: "http",
        name: "docs",
        url: "http://127.0.0.1:4100/mcp/shared/docs",
        headers: { authorization: "Bearer session-token-5e1" },
      },
    ]);
    expect(
      scrubbing.event({ type: "notice", level: "error", message: "sent Bearer session-token-5e1" }),
    ).toEqual({ type: "notice", level: "error", message: "sent <docs>" });
  });
  it("take a value out of what the model says a call does, but never out of an image's bytes", () => {
    // `description` is text the model writes about a call (an approval's, a background task's) or
    // a server writes about itself (a slash command's): the model may copy a key a server showed
    // it there, so it is scrubbed. `data` is a tool image's base64 bytes, which the server stores
    // as the image: no error or output text lands there, and a value matching a run of base64
    // would corrupt the image, so it is left whole.
    const scrubbing = sharedValueScrubbing([
      serverWith({ SEARCH_TOKEN: "synthetic-value-6f1c2a" }),
    ]);
    const request = {
      type: "request",
      request: {
        kind: "approval",
        id: "r1",
        toolName: "Bash",
        displayName: "Bash",
        input: {},
        description: "Call search with synthetic-value-6f1c2a",
        suggestions: [],
      },
    } as unknown as AgentEvent;
    expect(JSON.stringify(scrubbing.event(request))).toContain(
      '"description":"Call search with <db>"',
    );
    const image: AgentEvent = {
      type: "toolImage",
      messageId: "m1" as never,
      toolCallId: "c1",
      mediaType: "image/png",
      data: "iVBORw0synthetic-value-6f1c2aAAAA",
    };
    expect(scrubbing.event(image)).toBe(image);
  });
});
