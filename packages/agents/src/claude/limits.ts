import type { SubscriptionLimitReport } from "@gram/contracts";
import * as Predicate from "effect/Predicate";

const object = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? value : {};

export const claudeWindow = (window: string | undefined) => {
  if (window === "five_hour" || window === "seven_day") return { window } as const;
  if (window === "seven_day_opus" || window === "seven_day_sonnet")
    return {
      window: "seven_day",
      quota: window.slice("seven_day_".length),
      scope: "models",
    } as const;
  return undefined;
};

/** `get_usage` uses percentages and ISO resets; stream events use fractions and epoch seconds. */
export function claudeSubscriptionLimits(
  response: unknown,
): ReadonlyArray<SubscriptionLimitReport> {
  const raw = object(response);
  if (raw.rate_limits_available !== true) return [];
  const limits = object(raw.rate_limits);
  const extra = object(limits.extra_usage);
  const credits =
    extra.is_enabled === true &&
    !(typeof extra.utilization === "number" && extra.utilization >= 100);
  return ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"].flatMap((window) => {
    const pool = claudeWindow(window);
    if (!pool) return [];
    const value = object(limits[window]);
    const used = value.utilization;
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) return [];
    const resetsAt = typeof value.resets_at === "string" ? Date.parse(value.resets_at) : NaN;
    return [
      {
        status: "allowed" as const,
        ...pool,
        utilization: used / 100,
        ...(Number.isFinite(resetsAt) && resetsAt > 0 ? { resetsAt } : {}),
        ...(credits && used >= 100 ? { credits: true as const } : {}),
      },
    ];
  });
}
