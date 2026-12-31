import { InvalidState, type UsageOverviewQuery } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { aggregateUsage, type UsageRecord } from "./aggregate.ts";
import { breakdownCollector, type BreakdownNames } from "./breakdown.ts";
import { historyMetadataBytes, type UsageHistoryInput } from "./history-reader.ts";
import { mergeHistoryUsage } from "./history-merge.ts";
import { DAY_MS } from "../zone-time.ts";

export const USAGE_TURN_LIMIT = 50_000;
export const USAGE_MESSAGE_LIMIT = 50_000;
export const USAGE_MESSAGE_BYTES = 1_048_576;
export const USAGE_PAYLOAD_BYTES = 33_554_432;
export const USAGE_INLINE_BYTES = 512;
export const USAGE_MODEL_BYTES = 256;
export const USAGE_SNAPSHOT_BYTES = 4_096;

/** A turn with what its messages say of its agent and model, and which limits the period passed. */
export interface UsageTurnRow extends UsageRecord {
  readonly message_limit_exceeded: number;
  readonly payload_limit_exceeded: number;
  readonly model_limit_exceeded: number;
  readonly selected_bytes: number;
}

/** What `readUsageOverview` reads from the store. */
export interface UsageRows<E, R> {
  /** The turns and side answers started in `[from, to)`, at most one more than `USAGE_TURN_LIMIT`. */
  readonly records: (
    from: number,
    to: number,
  ) => Effect.Effect<
    {
      readonly turns: ReadonlyArray<UsageTurnRow>;
      readonly answers: ReadonlyArray<UsageRecord & { readonly bytes: number }>;
    },
    E,
    R
  >;
  readonly breakdownNames: (threadIds: readonly string[]) => Effect.Effect<BreakdownNames, E, R>;
}

export const readUsageOverview = <E, R>(
  rows: UsageRows<E, R>,
  query: UsageOverviewQuery,
  historyInput?: UsageHistoryInput,
) =>
  Effect.gen(function* () {
    const to =
      typeof historyInput === "object" && historyInput.to !== undefined
        ? historyInput.to
        : yield* Clock.currentTimeMillis;
    const from = to - query.days * DAY_MS;
    const { turns, answers } = yield* rows.records(from, to);
    const records: ReadonlyArray<UsageRecord> = [
      ...turns,
      ...answers.map((answer) => ({ ...answer, model_witness: answer.model, side: true })),
    ];
    if (records.length > USAGE_TURN_LIMIT)
      return yield* new InvalidState({
        message: "This period has more than 50,000 stored turns. Select a shorter period.",
      });
    if (turns.some((record) => record.message_limit_exceeded !== 0))
      return yield* new InvalidState({
        message: "This period has more than 50,000 linked messages. Select a shorter period.",
      });
    if (turns.some((record) => record.payload_limit_exceeded !== 0))
      return yield* new InvalidState({
        message:
          "This period exceeds the recorded usage payload budget (1 MiB per attribution projection, 4 KiB per turn snapshot, 32 MiB total). Select a shorter period.",
      });
    if (turns.some((record) => record.model_limit_exceeded !== 0))
      return yield* new InvalidState({
        message:
          "This period contains model metadata longer than 256 bytes. Recorded usage cannot be safely grouped.",
      });
    const history =
      typeof historyInput === "function" ? yield* historyInput({ from, to }) : historyInput;
    if (
      history !== undefined &&
      (turns[0]?.selected_bytes ?? 0) +
        answers.reduce((sum, answer) => sum + answer.bytes, 0) +
        historyMetadataBytes(history) >
        USAGE_PAYLOAD_BYTES
    )
      return yield* new InvalidState({
        message:
          "Combined recorded and CLI usage exceeds the 32 MiB accounting budget. Select a shorter period.",
      });
    const merged = history === undefined ? undefined : mergeHistoryUsage(records, history);
    if (merged !== undefined && merged.records.length > USAGE_TURN_LIMIT)
      return yield* new InvalidState({
        message:
          "This period has more than 50,000 combined usage records. Select a shorter period.",
      });
    const collector = breakdownCollector();
    const aggregated = aggregateUsage(merged?.records ?? records, query, to, collector.onCounted);
    const names = yield* rows.breakdownNames(collector.threadIds());
    const overview = {
      ...aggregated,
      breakdown: collector.build(names.threads, names.workspaces),
      ...(merged === undefined ? {} : { history: merged.coverage }),
      ...(history?.localLimitHistory === undefined ||
      (query.provider !== undefined && query.provider !== "codex")
        ? {}
        : { localLimitHistory: history.localLimitHistory }),
    };
    if (Object.values(overview.totals).some((n) => !Number.isSafeInteger(n)))
      return yield* new InvalidState({
        message: "Recorded token totals exceed the supported integer range.",
      });
    if (overview.rows.length > 2_000)
      return yield* new InvalidState({
        message:
          "This breakdown has more than 2,000 model/day groups. Select a shorter period or one provider.",
      });
    return overview;
  });
