import {
  LIMIT_NO_RESET_TTL_MS,
  limitExpiresAt,
  nextLimitReading,
  type LimitRecord,
  type LimitSample,
  type ServerEvent,
} from "@gram/contracts";
import { create } from "zustand";

type UsageLimitEvent = Extract<ServerEvent, { type: "usageLimit" }>;

/** The subscriptions the meter knows: the CLIs' own logins, never a gateway's. */
export const LIMIT_PROVIDERS = ["claude", "codex", "grok", "copilot"] as const;
export type LimitProvider = (typeof LIMIT_PROVIDERS)[number];

export const LIMIT_WINDOWS = ["fiveHour", "weekly", "monthly", "premium"] as const;
export type LimitWindow = (typeof LIMIT_WINDOWS)[number];

/**
 * The windows a provider's plan has: Grok's credits run by the week, with no 5-hour window;
 * Copilot's quotas by the month, its chat (`monthly`) and its premium requests (`premium`).
 */
export const windowsOf = (provider: LimitProvider): readonly LimitWindow[] =>
  provider === "grok"
    ? ["weekly"]
    : provider === "copilot"
      ? ["monthly", "premium"]
      : ["fiveHour", "weekly"];

/**
 * Whether running out of `window` stops the account's turns. Copilot's premium requests stop
 * only the premium models (`auto` and the included ones still run), so they never set the meter.
 */
export const stopsAccount = (window: LimitWindow): boolean => window !== "premium";

/**
 * The share of a window used from which the meter turns warning-coloured. Below it the meter stays
 * neutral, so the title bar's only amber is what needs you until a limit is truly close.
 */
export const LIMIT_WARN_AT = 0.9;

/** How long a reading without a reset time stays current (`LIMIT_NO_RESET_TTL_MS`). */
export const NO_RESET_TTL_MS = LIMIT_NO_RESET_TTL_MS;

/** A reading no agent has repeated for this long shows its age. */
export const LIMIT_STALE_MS = 10 * 60 * 1000;

const REPEAT_QUIET_MS = 60 * 1000;

/** The latest reading of one provider's window. */
export interface UsageLimit {
  /** From 0 to 1. */
  readonly utilization: number;
  /** Epoch ms; absent when the agent gave none. */
  readonly resetsAt?: number;
  readonly status: UsageLimitEvent["status"];
  /** The agent goes on past the window on credits: a full window here is no stop. */
  readonly credits?: true;
  /** The agent has credits to go on with, however much of the window is used (Codex). */
  readonly creditsAvailable?: true;
  readonly creditsUnlimited?: true;
  /** The credits left, as the agent gave them. */
  readonly creditsBalance?: string;
  /** Epoch ms it stops counting: its reset, or `NO_RESET_TTL_MS` after it arrived without one. */
  readonly expiresAt: number;
  /** Epoch ms the latest reading arrived; absent in a reading made up for display. */
  readonly at?: number;
  /** The window's readings so far, one per change in use, for the forecast. */
  readonly samples?: ReadonlyArray<LimitSample>;
}

export type UsageLimits = {
  readonly [P in LimitProvider]?: { readonly [W in LimitWindow]?: UsageLimit };
};

/** The agent's window name as the meter's, or `undefined` for one it doesn't show (overage, per-model). */
export const limitWindowOf = (
  window: string,
  quota?: string,
  scope?: "account" | "models",
): LimitWindow | undefined => {
  if (window === "five_hour") return "fiveHour";
  if (window === "seven_day") return "weekly";
  if (window !== "monthly") return undefined;
  return quota === "premium_interactions" || scope === "models" ? "premium" : "monthly";
};

const isProvider = (agent: string): agent is LimitProvider =>
  (LIMIT_PROVIDERS as readonly string[]).includes(agent);

/**
 * `limits` with `event`, read at `now`, in it, or `limits` itself when the reading isn't one the
 * meter shows: a gateway's, another agent's, another window's, one with no share used and not at
 * the limit, or one whose reset has already passed. A later reading replaces the window's last,
 * so the next plain reading clears a rejection.
 */
export function withReading(limits: UsageLimits, event: UsageLimitEvent, now: number): UsageLimits {
  if (event.accountScope !== undefined) return limits;
  const window = limitWindowOf(event.window, event.quota, event.scope);
  if (event.gateway === true || !isProvider(event.agent) || window === undefined) return limits;
  const before = limits[event.agent]?.[window];
  const reading = nextLimitReading(
    before === undefined
      ? undefined
      : {
          ...before,
          at: before.at ?? before.expiresAt - NO_RESET_TTL_MS,
          samples: before.samples ?? [],
        },
    event,
    now,
  );
  if (reading === undefined || (before !== undefined && reading.at === before.at)) return limits;
  if (
    before?.at !== undefined &&
    before.utilization === reading.utilization &&
    before.status === reading.status &&
    before.credits === reading.credits &&
    before.creditsAvailable === reading.creditsAvailable &&
    before.creditsUnlimited === reading.creditsUnlimited &&
    before.creditsBalance === reading.creditsBalance &&
    before.resetsAt === reading.resetsAt &&
    now - before.at < REPEAT_QUIET_MS
  )
    return limits;
  return { ...limits, [event.agent]: { ...limits[event.agent], [window]: limitOf(reading) } };
}

const limitOf = (reading: Omit<LimitRecord, "agent" | "window" | "profileId">): UsageLimit => ({
  utilization: reading.utilization,
  status: reading.status,
  ...(reading.resetsAt === undefined ? {} : { resetsAt: reading.resetsAt }),
  ...(reading.credits === true ? { credits: true as const } : {}),
  ...(reading.creditsAvailable === true ? { creditsAvailable: true as const } : {}),
  ...(reading.creditsUnlimited === true ? { creditsUnlimited: true as const } : {}),
  ...(reading.creditsBalance === undefined ? {} : { creditsBalance: reading.creditsBalance }),
  expiresAt: limitExpiresAt(reading),
  at: reading.at,
  samples: reading.samples,
});

/**
 * The readings the server kept, as it replays them to a client that connects: the subscription's
 * windows the meter shows, still current at `now`. They replace whatever the client had.
 */
export function limitsOf(records: ReadonlyArray<LimitRecord>, now: number): UsageLimits {
  let limits: UsageLimits = {};
  for (const record of records) {
    const window = limitWindowOf(record.window, record.quota, record.scope);
    if (record.profileId !== undefined || !isProvider(record.agent) || window === undefined)
      continue;
    const limit = limitOf(record);
    if (limit.expiresAt <= now) continue;
    limits = { ...limits, [record.agent]: { ...limits[record.agent], [window]: limit } };
  }
  return limits;
}

/**
 * A reading still current at `now`: one whose reset has passed says nothing about the new window,
 * and one without a reset lapses `NO_RESET_TTL_MS` after it came.
 */
export const currentLimit = (limit: UsageLimit | undefined, now: number): UsageLimit | undefined =>
  limit === undefined || limit.expiresAt <= now ? undefined : limit;

/**
 * Why a window has no current reading, for the meter to say rather than a bare dash: its window
 * reset since the last one (`reset`), its last one lapsed with no reset known (`lapsed`), or the
 * agent hasn't reported the window in this run of Gram (`unreported`). Claude Code reports one
 * window at a time with its replies, so the other one can be missing for as long as it is quiet.
 */
export const missingReading = (
  limit: UsageLimit | undefined,
  now: number,
): "reset" | "lapsed" | "unreported" | undefined => {
  if (currentLimit(limit, now) !== undefined) return undefined;
  if (limit === undefined) return "unreported";
  return limit.resetsAt !== undefined && limit.resetsAt <= now ? "reset" : "lapsed";
};

export interface TightestLimit {
  readonly provider: LimitProvider;
  readonly window: LimitWindow;
  readonly limit: UsageLimit;
}

/**
 * The current reading closest to its limit, of `providers` (every one by default); on a tie, the
 * one that resets first.
 */
export function tightestLimit(
  limits: UsageLimits,
  now: number,
  providers: readonly LimitProvider[] = LIMIT_PROVIDERS,
): TightestLimit | undefined {
  let best: TightestLimit | undefined;
  for (const provider of providers)
    for (const window of LIMIT_WINDOWS) {
      const limit = stopsAccount(window)
        ? currentLimit(limits[provider]?.[window], now)
        : undefined;
      if (limit === undefined) continue;
      if (
        best === undefined ||
        limit.utilization > best.limit.utilization ||
        (limit.utilization === best.limit.utilization &&
          (limit.resetsAt ?? Infinity) < (best.limit.resetsAt ?? Infinity))
      )
        best = { provider, window, limit };
    }
  return best;
}

/** What the title bar's meter shows, and why: the thread's own agent's, or the highest of all. */
export interface ShownLimit extends TightestLimit {
  readonly why: "agent" | "highest";
}

/**
 * The meter's reading: on a thread, its own agent's closest window, so a Claude thread never shows
 * Codex's number; another provider's only once that one warns (`limitWarns`) and is higher, since a
 * limit about to stop work matters wherever it is. Off a thread, or for an agent with no reading
 * (or none the meter knows), the highest of all.
 */
export function shownLimit(
  limits: UsageLimits,
  now: number,
  agent: string | undefined,
): ShownLimit | undefined {
  const highest = tightestLimit(limits, now);
  if (highest === undefined) return undefined;
  const own =
    agent !== undefined && isProvider(agent) ? tightestLimit(limits, now, [agent]) : undefined;
  if (own === undefined) return { ...highest, why: "highest" };
  if (highest.provider !== own.provider && limitWarns(highest.limit) && !limitWarns(own.limit))
    return { ...highest, why: "highest" };
  return { ...own, why: "agent" };
}

/** The soonest expiry after `now` among the readings, when the meter next has to look again. */
export function nextExpiry(limits: UsageLimits, now: number): number | undefined {
  let soonest: number | undefined;
  for (const provider of LIMIT_PROVIDERS)
    for (const window of LIMIT_WINDOWS) {
      const at = limits[provider]?.[window]?.expiresAt;
      if (at !== undefined && at > now && (soonest === undefined || at < soonest)) soonest = at;
    }
  return soonest;
}

/**
 * The soonest moment after `now` the meter reads differently with no new reading: one expires, or
 * one turns stale (`LIMIT_STALE_MS`).
 */
export function nextLimitChange(limits: UsageLimits, now: number): number | undefined {
  let soonest = nextExpiry(limits, now);
  for (const provider of LIMIT_PROVIDERS)
    for (const window of LIMIT_WINDOWS) {
      const at = limits[provider]?.[window]?.at;
      const staleAt = at === undefined ? undefined : at + LIMIT_STALE_MS;
      if (staleAt !== undefined && staleAt > now && (soonest === undefined || staleAt < soonest))
        soonest = staleAt;
    }
  return soonest;
}

/** When the newest reading arrived, or 0 with none. */
export function latestReadingAt(limits: UsageLimits): number {
  let latest = 0;
  for (const provider of LIMIT_PROVIDERS)
    for (const window of LIMIT_WINDOWS)
      latest = Math.max(latest, limits[provider]?.[window]?.at ?? 0);
  return latest;
}

export const limitWarns = (limit: UsageLimit): boolean =>
  limit.status === "rejected" || limit.utilization >= LIMIT_WARN_AT;

/**
 * Whether a window is spent with nothing to carry on: refused or full, and no credits behind it.
 * The meter turns red for it; a full window on credits stays a warning.
 */
export const limitSpent = (limit: UsageLimit): boolean =>
  limit.credits !== true && (limit.status === "rejected" || limit.utilization >= 1);

/**
 * A reading's colour: neutral below 90% of the window, the warning amber from there, red once it is
 * spent with no credits (`limitSpent`).
 */
export const limitTone = (limit: UsageLimit): "neutral" | "warning" | "spent" =>
  limitSpent(limit) ? "spent" : limitWarns(limit) ? "warning" : "neutral";

/** Whether no agent has repeated `limit` for `LIMIT_STALE_MS`, so its age is worth showing. */
export const limitStale = (limit: UsageLimit, now: number): boolean =>
  limit.at !== undefined && now - limit.at >= LIMIT_STALE_MS;

interface UsageLimitsState {
  readonly limits: UsageLimits;
  record(event: UsageLimitEvent): void;
  replace(records: ReadonlyArray<LimitRecord>): void;
}

/**
 * Subscription limits as app state: the readings the server kept, replayed when the client
 * connects, then every `usageLimit` reading it forwards. Only the latest per provider and window
 * is kept, with that window's samples for the forecast.
 */
export const useUsageLimits = create<UsageLimitsState>()((set) => ({
  limits: {},
  record: (event) =>
    set((s) => {
      const limits = withReading(s.limits, event, Date.now());
      return limits === s.limits ? s : { limits };
    }),
  replace: (records) => set({ limits: limitsOf(records, Date.now()) }),
}));
