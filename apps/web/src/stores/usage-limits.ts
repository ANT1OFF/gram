import {
  LIMIT_NO_RESET_TTL_MS,
  isAntigravityGeminiModel,
  type ModelRef,
  limitExpiresAt,
  limitTrackedForSummary,
  nextLimitReading,
  type LimitRecord,
  type LimitSample,
  type ServerEvent,
} from "@gram/contracts";
import { create } from "zustand";

type UsageLimitEvent = Extract<ServerEvent, { type: "usageLimit" }>;

/** The subscriptions the meter knows: the CLIs' own logins, never a gateway's. */
export const LIMIT_PROVIDERS = ["claude", "codex", "antigravity", "grok", "copilot"] as const;
export type LimitProvider = (typeof LIMIT_PROVIDERS)[number];

export const LIMIT_WINDOWS = ["fiveHour", "weekly", "monthly", "premium"] as const;
export type LimitWindow = (typeof LIMIT_WINDOWS)[number];

const PLAN_WINDOWS: Partial<Record<LimitProvider, readonly LimitWindow[]>> = {
  grok: ["weekly"],
  copilot: ["monthly", "premium"],
};

/**
 * The windows a provider's plan has: Grok's credits run by the week, with no 5-hour window;
 * Copilot's quotas by the month, its chat (`monthly`) and its premium requests (`premium`).
 */
export const windowsOf = (provider: LimitProvider): readonly LimitWindow[] =>
  PLAN_WINDOWS[provider] ?? ["fiveHour", "weekly"];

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

const REPEATED = [
  "utilization",
  "status",
  "credits",
  "creditsAvailable",
  "creditsUnlimited",
  "creditsBalance",
  "resetsAt",
] as const;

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

export const ADVISORY_POOLS = [
  { provider: "claude", quota: "opus", label: "Claude Code (Opus)" },
  { provider: "claude", quota: "sonnet", label: "Claude Code (Sonnet)" },
  { provider: "antigravity", quota: "3p", label: "Antigravity (Claude/GPT)" },
] as const;
export type AdvisoryPool = (typeof ADVISORY_POOLS)[number];
type Windows = Readonly<Partial<Record<LimitWindow, UsageLimit>>>;

/** Advisory pools have independent readings and never set the account meter or retry time. */
export type UsageLimits = {
  readonly [P in LimitProvider]?: Windows & {
    readonly pools?: Partial<Record<AdvisoryPool["quota"], Windows>>;
  };
};

/** The agent's window name as the meter's, or `undefined` for one it doesn't show (overage, per-model). */
export const limitWindowOf = (
  window: string,
  scope?: "account" | "models",
): LimitWindow | undefined =>
  window === "five_hour"
    ? "fiveHour"
    : window === "seven_day"
      ? "weekly"
      : window === "monthly"
        ? scope === "models"
          ? "premium"
          : "monthly"
        : undefined;

const isProvider = (agent: string): agent is LimitProvider =>
  (LIMIT_PROVIDERS as readonly string[]).includes(agent);

function slotOf(record: Pick<LimitRecord, "agent" | "quota" | "scope" | "window">) {
  const { agent, scope, quota } = record;
  if (!isProvider(agent)) return undefined;
  const window = limitWindowOf(record.window, scope);
  if (!window) return undefined;
  const pool = ADVISORY_POOLS.find((p) => p.provider === agent && p.quota === quota);
  if (pool !== undefined) return { agent, window, pool: pool.quota };
  if (limitTrackedForSummary(record) || (agent === "copilot" && window === "premium"))
    return { agent, window, pool: undefined };
  return undefined;
}

type Slot = NonNullable<ReturnType<typeof slotOf>>;

function put(limits: UsageLimits, { agent, window, pool }: Slot, reading: UsageLimit): UsageLimits {
  const existing = limits[agent];
  if (pool === undefined) return { ...limits, [agent]: { ...existing, [window]: reading } };
  const pools = existing?.pools;
  return {
    ...limits,
    [agent]: { ...existing, pools: { ...pools, [pool]: { ...pools?.[pool], [window]: reading } } },
  };
}

/**
 * `limits` with `event`, read at `now`, in it, or `limits` itself when the reading isn't one the
 * meter shows: a gateway's, another agent's, another window's, one with no share used and not at
 * the limit, or one whose reset has already passed. A later reading replaces the window's last,
 * so the next plain reading clears a rejection.
 */
export function withReading(limits: UsageLimits, event: UsageLimitEvent, now: number): UsageLimits {
  if (event.accountScope !== undefined) return limits;
  const slot = slotOf(event);
  if (event.gateway === true || event.profileId !== undefined || !slot) return limits;
  const provider = limits[slot.agent];
  const before = (slot.pool === undefined ? provider : provider?.pools?.[slot.pool])?.[slot.window];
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
    REPEATED.every((key) => before[key] === reading[key]) &&
    now - before.at < REPEAT_QUIET_MS
  )
    return limits;
  return put(limits, slot, limitOf(reading));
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
    const slot = slotOf(record);
    if (record.profileId !== undefined || !slot) continue;
    const limit = limitOf(record);
    if (limit.expiresAt <= now) continue;
    limits = put(limits, slot, limit);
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
  readonly pool?: AdvisoryPool;
  readonly provider: LimitProvider;
  readonly window: LimitWindow;
  readonly limit: UsageLimit;
}

/**
 * The current reading closest to its limit, of `providers` (every one by default); on a tie, the
 * one that resets first. Copilot's premium requests stop only the premium models (`auto` and the
 * included ones still run), so they never count.
 */
export function tightestLimit(
  limits: UsageLimits,
  now: number,
  providers: readonly LimitProvider[] = LIMIT_PROVIDERS,
): TightestLimit | undefined {
  return closest(providers.flatMap((provider) => currentWindows(limits, now, provider)));
}

function currentWindows(
  limits: UsageLimits,
  now: number,
  provider: LimitProvider,
  pool?: AdvisoryPool,
): TightestLimit[] {
  const account = limits[provider];
  const windows = pool === undefined ? account : account?.pools?.[pool.quota];
  return LIMIT_WINDOWS.flatMap((window) => {
    const limit = currentLimit(windows?.[window], now);
    return !limit || window === "premium"
      ? []
      : [{ provider, window, limit, ...(pool === undefined ? {} : { pool }) }];
  });
}

function closest(readings: readonly TightestLimit[]): TightestLimit | undefined {
  let best: TightestLimit | undefined;
  for (const reading of readings) {
    const { limit } = reading;
    if (
      !best ||
      limit.utilization > best.limit.utilization ||
      (limit.utilization === best.limit.utilization &&
        (limit.resetsAt ?? Infinity) < (best.limit.resetsAt ?? Infinity))
    )
      best = reading;
  }
  return best;
}

export interface ShownLimit extends TightestLimit {
  readonly why: "agent" | "highest";
  /** The thread's own pool, also when the title bar warns about a different provider. */
  readonly thread?: Pick<TightestLimit, "provider" | "pool">;
}

function appliesToThread(reading: TightestLimit, active: ModelRef | string | undefined): boolean {
  if (typeof active === "string") return reading.provider === active && !reading.pool;
  if (!active || active.profileId !== undefined || reading.provider !== active.agent) return false;
  if (reading.provider === "antigravity") {
    return reading.pool === undefined
      ? isAntigravityGeminiModel(active.model)
      : /^(claude|gpt)(-|$)/i.test(active.model);
  }
  return !reading.pool || active.model.toLowerCase().split("-").includes(reading.pool.quota);
}

/** Match the active model before considering warnings from other providers. A sibling
 * pool on the same agent must never displace this thread's own reading. */
export function shownLimit(
  limits: UsageLimits,
  now: number,
  active: ModelRef | string | undefined,
): ShownLimit | undefined {
  const primary = LIMIT_PROVIDERS.flatMap((provider) => currentWindows(limits, now, provider));
  const all = [
    ...primary,
    ...ADVISORY_POOLS.flatMap((pool) => currentWindows(limits, now, pool.provider, pool)),
  ];
  const own = closest(all.filter((reading) => appliesToThread(reading, active)));
  if (!own) {
    const premium = currentLimit(limits.copilot?.premium, now);
    const highest =
      closest(all) ??
      (premium && { provider: "copilot" as const, window: "premium" as const, limit: premium });
    return highest && { ...highest, why: "highest" };
  }
  const warning = closest(primary.filter((reading) => reading.provider !== own.provider));
  if (warning && limitWarns(warning.limit) && !limitWarns(own.limit)) {
    return { ...warning, why: "highest", thread: own };
  }
  return { ...own, why: "agent", thread: own };
}

/** One section owns the highlighted window, and only the active pool gets the badge. */
export function meterSection(shown: ShownLimit, provider: LimitProvider, pool?: AdvisoryPool) {
  const matches = (target: ShownLimit["thread"]) =>
    target?.provider === provider && target.pool?.quota === pool?.quota;
  return { thisThread: matches(shown.thread), shown: matches(shown) ? shown.window : undefined };
}

const allLimits = (limits: UsageLimits): UsageLimit[] =>
  LIMIT_PROVIDERS.flatMap((provider) =>
    [limits[provider], ...Object.values(limits[provider]?.pools ?? {})].flatMap((windows) =>
      LIMIT_WINDOWS.flatMap((window) => windows?.[window] ?? []),
    ),
  );

const soonestAfter = (
  now: number,
  times: ReadonlyArray<number | undefined>,
): number | undefined => {
  const after = times.filter((at): at is number => at !== undefined && at > now);
  return after.length === 0 ? undefined : Math.min(...after);
};

/** The soonest expiry after `now` among the readings, when the meter next has to look again. */
export const nextExpiry = (limits: UsageLimits, now: number): number | undefined =>
  soonestAfter(
    now,
    allLimits(limits).map((limit) => limit.expiresAt),
  );

/**
 * The soonest moment after `now` the meter reads differently with no new reading: one expires, or
 * one turns stale (`LIMIT_STALE_MS`).
 */
export const nextLimitChange = (limits: UsageLimits, now: number): number | undefined =>
  soonestAfter(
    now,
    allLimits(limits).flatMap((limit) => [
      limit.expiresAt,
      limit.at === undefined ? undefined : limit.at + LIMIT_STALE_MS,
    ]),
  );

/** When the newest reading arrived, or 0 with none. */
export const latestReadingAt = (limits: UsageLimits): number =>
  Math.max(0, ...allLimits(limits).map((limit) => limit.at ?? 0));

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
