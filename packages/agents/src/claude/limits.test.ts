import { MessageId } from "@gram/contracts";
import { makeMapper } from "./mapper.ts";
import { expect, it } from "vitest";
import { claudeSubscriptionLimits } from "./limits.ts";
it("preserves reported weekly family shares independently of the account", () => {
  expect(
    claudeSubscriptionLimits({
      rate_limits_available: true,
      rate_limits: {
        seven_day: { utilization: 12 },
        seven_day_opus: { utilization: 90 },
        seven_day_sonnet: null,
      },
    }),
  ).toEqual([
    { window: "seven_day", status: "allowed", utilization: 0.12 },
    { window: "seven_day", scope: "models", quota: "opus", status: "allowed", utilization: 0.9 },
  ]);
});

it("keeps per-family stream shares out of the account window", () => {
  const mapper = makeMapper({ newMessageId: () => MessageId.make("m") });
  expect(
    mapper.map({
      type: "rate_limit_event",
      uuid: "11111111-1111-1111-1111-111111111111",
      session_id: "s",
      rate_limit_info: { status: "allowed", rateLimitType: "seven_day_opus", utilization: 0.8 },
    }),
  ).toEqual([
    {
      type: "rateLimit",
      status: "allowed",
      window: "seven_day",
      scope: "models",
      quota: "opus",
      utilization: 0.8,
    },
  ]);
});
