import type { AgentEvent, SessionMcpServer } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { sharedValueScrubbing } from "./scrubbed-events.ts";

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

  it("put a notice in place of an event the scrub left unreadable, never the event as it was", () => {
    const scrubbing = sharedValueScrubbing([serverWith({ MODE: "awaitingApproval" })]);
    const said = scrubbing.event({ type: "status", status: "awaitingApproval" });
    expect(said.type).toBe("notice");
    expect(JSON.stringify(said)).not.toContain("awaitingApproval");
  });
});
