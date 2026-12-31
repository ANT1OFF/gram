import {
  AgentKind,
  coarsenCreditPoints,
  coarsenLimitPoints,
  creditBalanceNumber,
  isSubscriptionLimitWindow,
  limitTrackedForSummary,
  sameLimitWindow,
  LIMIT_HISTORY_BUCKET_MS,
  LIMIT_HISTORY_RETENTION_MS,
  limitHistoryBucket,
  limitHistoryStep,
  type CreditHistoryPoint,
  type CreditHistorySeries,
  type LimitHistoryDays,
  type LimitHistoryPoint,
  type LimitHistorySeries,
  type LimitRecord,
  type UsageLimitHistory,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DAY_MS as DAY } from "../zone-time.ts";

/** How often, at most, a write also prunes what has aged past `LIMIT_HISTORY_RETENTION_MS`. */
export const LIMIT_HISTORY_PRUNE_EVERY_MS = 60 * 60_000;

/** One quarter hour of a limit window, as stored. */
export interface WindowRow {
  readonly agent: string;
  readonly limit_window: string;
  readonly bucket: number;
  readonly window_id: number;
  readonly utilization: number;
  readonly peak: number;
  readonly resets_at: number | null;
}

interface WindowState {
  readonly at: number;
  readonly bucket: number;
  readonly windowId: number;
  readonly utilization: number;
  readonly peak: number;
  readonly resetsAt?: number;
}
/** One quarter hour of an account's credit balance, as stored. */
export interface CreditRow {
  readonly agent: string;
  readonly bucket: number;
  readonly balance: number;
  readonly spent: number;
  readonly added: number;
}

interface CreditState {
  readonly bucket: number;
  readonly balance: number;
  readonly spent: number;
  readonly added: number;
}

/** What the limit history reads and writes in the store. */
export interface LimitHistoryRows {
  /** The latest row of a window at or before `bucket`. */
  readonly latestWindow: (
    agent: string,
    window: string,
    bucket: number,
  ) => Effect.Effect<WindowRow | undefined>;
  readonly latestCredit: (agent: string, bucket: number) => Effect.Effect<CreditRow | undefined>;
  /** Stores a window's quarter hour, keeping the highest `peak` it was given. */
  readonly putWindow: (row: WindowRow) => Effect.Effect<void>;
  readonly putCredit: (row: CreditRow) => Effect.Effect<void>;
  /** Drops the rows before `oldest` and after `newest`. */
  readonly prune: (oldest: number, newest: number) => Effect.Effect<void>;
  /** The rows from `from` to `to`, each series oldest first, and the oldest quarter hour kept. */
  readonly between: (
    from: number,
    to: number,
  ) => Effect.Effect<{
    readonly windows: ReadonlyArray<WindowRow>;
    readonly credits: ReadonlyArray<CreditRow>;
    readonly since: number | undefined;
  }>;
}

export interface LimitHistoryStore {
  /**
   * Takes a reading read at `at` into its quarter-hour bucket: the window's share (last and
   * highest) and reset, and the account's credit balance when it names one. Only the CLI's own
   * login and the windows the meter shows; a gateway profile's reading is not kept. Writes only
   * when the bucket changes, and prunes at most once an hour.
   */
  readonly sample: (record: LimitRecord, at: number) => Effect.Effect<void>;
  /** Drops every bucket older than the retention, or ahead of `now` from a clock set back. */
  readonly prune: (now: number) => Effect.Effect<void>;
  /** The period's series at its step (`limitHistoryStep`), oldest first. */
  readonly read: (days: LimitHistoryDays, now: number) => Effect.Effect<UsageLimitHistory>;
}

/**
 * The downsampled limit history in `usage_limit_history` and `usage_credit_history`
 * (`0005_usage_limit_history`): one row per agent, window and quarter hour, two where the window
 * reset inside the quarter hour (`window_id` tells them apart), at most
 * `LIMIT_HISTORY_RETENTION_MS / LIMIT_HISTORY_BUCKET_MS` per series, the oldest pruned as they age.
 * It holds the shares, resets and balances the meter already shows, nothing else: of a window with
 * several quotas, only the one that stops the account (`limitStopsAccount`), Copilot's `chat`.
 */
export function makeLimitHistory(rows: LimitHistoryRows) {
  const lastWindow = new Map<string, WindowState>();
  const recovered = new Set<string>();
  const lastCredit = new Map<string, CreditState>();
  const recoveredCredit = new Set<string>();
  let prunedAt = -Infinity;

  const prune: LimitHistoryStore["prune"] = (now) =>
    Effect.gen(function* () {
      prunedAt = now;
      yield* rows.prune(now - LIMIT_HISTORY_RETENTION_MS, now + DAY);
    });

  const latest = (agent: string, window: string, bucket: number) =>
    Effect.gen(function* () {
      const key = `${agent}/${window}`;
      const known = lastWindow.get(key);
      if (known !== undefined || recovered.has(key)) return known;
      recovered.add(key);
      const row = yield* rows.latestWindow(agent, window, bucket);
      if (row === undefined) return undefined;
      const state: WindowState = {
        at: row.bucket,
        bucket: row.bucket,
        windowId: row.window_id,
        utilization: row.utilization,
        peak: row.peak,
        ...(row.resets_at === null ? {} : { resetsAt: row.resets_at }),
      };
      lastWindow.set(key, state);
      return state;
    });

  const latestCredit = (agent: string, bucket: number) =>
    Effect.gen(function* () {
      const known = lastCredit.get(agent);
      if (known !== undefined || recoveredCredit.has(agent)) return known;
      recoveredCredit.add(agent);
      const row = yield* rows.latestCredit(agent, bucket);
      if (row === undefined) return undefined;
      const state: CreditState = {
        bucket: row.bucket,
        balance: row.balance,
        spent: row.spent,
        added: row.added,
      };
      lastCredit.set(agent, state);
      return state;
    });

  const sample: LimitHistoryStore["sample"] = (record, at) =>
    Effect.gen(function* () {
      if (
        record.profileId !== undefined ||
        !isSubscriptionLimitWindow(record.window) ||
        !limitTrackedForSummary(record)
      )
        return;
      if (at - prunedAt >= LIMIT_HISTORY_PRUNE_EVERY_MS) yield* prune(at);
      const bucket = limitHistoryBucket(at);
      const key = `${record.agent}/${record.window}`;
      const before = yield* latest(record.agent, record.window, bucket);
      const utilization = Math.min(1, Math.max(0, record.utilization));
      const same =
        before !== undefined &&
        sameLimitWindow(before, { resetsAt: record.resetsAt, utilization }, at);
      const fresh = record.resetsAt ?? at;
      const windowId = same
        ? before.windowId
        : before !== undefined && fresh === before.windowId
          ? at
          : fresh;
      const peak =
        same && before.bucket === bucket ? Math.max(before.peak, utilization) : utilization;
      const next: WindowState = {
        at,
        bucket,
        windowId,
        utilization,
        peak,
        ...(record.resetsAt === undefined ? {} : { resetsAt: record.resetsAt }),
      };
      lastWindow.set(key, next);
      if (
        before === undefined ||
        before.bucket !== bucket ||
        before.windowId !== windowId ||
        before.utilization !== utilization ||
        before.peak !== peak ||
        before.resetsAt !== next.resetsAt
      ) {
        yield* rows.putWindow({
          agent: record.agent,
          limit_window: record.window,
          bucket,
          window_id: windowId,
          utilization,
          peak,
          resets_at: record.resetsAt ?? null,
        });
      }
      const balance = creditBalanceNumber(record.creditsBalance);
      if (balance === undefined) return;
      const credit = yield* latestCredit(record.agent, bucket);
      if (credit !== undefined && credit.bucket === bucket && credit.balance === balance) return;
      const change = credit === undefined ? 0 : balance - credit.balance;
      const carried = credit?.bucket === bucket ? credit : { spent: 0, added: 0 };
      const kept: CreditState = {
        bucket,
        balance,
        spent: carried.spent + Math.max(0, -change),
        added: carried.added + Math.max(0, change),
      };
      lastCredit.set(record.agent, kept);
      yield* rows.putCredit({ agent: record.agent, ...kept });
    });

  const read: LimitHistoryStore["read"] = (days, now) =>
    Effect.gen(function* () {
      const step = limitHistoryStep(days);
      const to = now;
      const from = limitHistoryBucket(now - days * DAY, step);
      const kept = yield* rows.between(from, to);
      type Series = { agent: AgentKind; window: string; points: LimitHistoryPoint[] };
      const byWindow = new Map<string, Series>();
      for (const row of kept.windows) {
        if (!isAgent(row.agent)) continue;
        const key = `${row.agent}/${row.limit_window}`;
        const series: Series = byWindow.get(key) ?? {
          agent: row.agent,
          window: row.limit_window,
          points: [],
        };
        series.points.push({
          at: row.bucket,
          windowId: row.window_id,
          utilization: row.utilization,
          peak: row.peak,
          ...(row.resets_at === null ? {} : { resetsAt: row.resets_at }),
        });
        byWindow.set(key, series);
      }
      const byAgent = new Map<AgentKind, CreditHistoryPoint[]>();
      for (const row of kept.credits) {
        if (!isAgent(row.agent)) continue;
        const points = byAgent.get(row.agent) ?? [];
        points.push({ at: row.bucket, balance: row.balance, spent: row.spent, added: row.added });
        byAgent.set(row.agent, points);
      }
      const windows: LimitHistorySeries[] = [...byWindow.values()].map((series) => ({
        ...series,
        points:
          step === LIMIT_HISTORY_BUCKET_MS
            ? series.points
            : coarsenLimitPoints(series.points, step),
      }));
      const credits: CreditHistorySeries[] = [...byAgent].map(([agent, points]) => ({
        agent,
        points: step === LIMIT_HISTORY_BUCKET_MS ? points : coarsenCreditPoints(points, step),
      }));
      return {
        from,
        to,
        step,
        ...(kept.since === undefined ? {} : { since: kept.since }),
        windows,
        credits,
      } satisfies UsageLimitHistory;
    });

  return { sample, prune, read } satisfies LimitHistoryStore;
}

const isAgent = Schema.is(AgentKind);
