import { type AgentFailureKind, isSpendCap } from "@gram/contracts";

const KIND_LABEL: Record<AgentFailureKind, string> = {
  rateLimit: "Rate limited",
  auth: "Not signed in",
  modelUnavailable: "Model unavailable",
  gatewayRefused: "Gateway refused",
  costGuard: "Spending limit",
  network: "Connection failed",
  unknown: "Turn failed",
};

/**
 * How a failed turn failed, in a few words: an error card's title, a stopped worker's lead. A rate
 * limit that won't clear by retrying is the subscription's usage limit, spent, and says so: "Rate
 * limited" is kept for the provider throttling requests (HTTP 429), which a retry may get past.
 */
export const failureLabel = (
  kind: AgentFailureKind,
  retryable?: boolean,
  httpStatus?: number,
  refused?: boolean,
): string =>
  refused === true
    ? REFUSED
    : kind === "rateLimit" && retryable === false
      ? USAGE_LIMIT
      : isSpendCap({ kind, httpStatus })
        ? SPEND_CAP
        : ((KIND_LABEL as Partial<Record<string, string>>)[kind] ?? "Turn failed");

/** A turn the provider's safety policy refused (`isProviderRefusal`): not a crash, not a retry. */
export const REFUSED = "Refused by the provider";

/** A spend cap's title (`isSpendCap`): the host's words follow it. */
export const SPEND_CAP = "Spend cap reached";

/** A spent usage limit's title. */
export const USAGE_LIMIT = "Usage limit reached";

/** A spent usage limit's title before its reset: "Usage limit · resets 11:15". */
export const USAGE_LIMIT_SHORT = "Usage limit";
