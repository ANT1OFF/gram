import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { RateLimitEvent } from "./agent.ts";
import { ServerEvent } from "./events.ts";
import { HostSessionEvent } from "./rpc/host.ts";

const premium = {
  status: "rejected",
  window: "monthly",
  quota: "premium_interactions",
  scope: "models",
  utilization: 1,
  resetsAt: 4_000_000,
} as const;

describe("a limit report's quota and scope", () => {
  it("cross the host's session events, the agent's report and the server's events intact", () => {
    const report = { type: "rateLimit", ...premium };
    expect(Schema.decodeUnknownSync(RateLimitEvent)(report)).toEqual(report);
    expect(Schema.decodeUnknownSync(HostSessionEvent)({ seq: 1, event: report })).toEqual({
      seq: 1,
      event: report,
    });
    const reading = { type: "usageLimit", threadId: "t-1", agent: "copilot", ...premium };
    expect(Schema.decodeUnknownSync(ServerEvent)(reading)).toEqual(reading);
    const notice = { type: "rateLimit", threadId: "t-1", ...premium };
    expect(Schema.decodeUnknownSync(ServerEvent)(notice)).toEqual(notice);
  });
});
