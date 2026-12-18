import {
  isSubscriptionLimitWindow,
  limitAppliesToModel,
  LimitRecord,
  limitCurrent,
  nextLimitReading,
  type ServerEvent,
  type AgentKind,
  type LimitReport,
  type SubscriptionLimitReport,
  type LimitHistoryDays,
  type UsageLimitHistory,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { EventHub } from "../events/event-hub.ts";
import { SqlClient, type SqlError } from "../platform/unstable.ts";
import { makeLimitHistory } from "./limit-history.ts";
import { makeAccountScope } from "./account-scope.ts";

type UsageLimitEvent = Extract<ServerEvent, { type: "usageLimit" }>;

const LIMIT_WRITE_EVERY_MS = 60_000;

const run = <A>(effect: Effect.Effect<A, SqlError>) =>
  effect.pipe(Effect.catch((error) => Effect.die(error)));
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(LimitRecord));
const encode = Schema.encodeSync(Schema.fromJsonString(LimitRecord));
type LimitKey = Pick<LimitRecord, "agent" | "profileId" | "accountScope" | "window" | "quota">;
const keyOf = (record: LimitKey) =>
  record.quota !== undefined
    ? JSON.stringify([
        record.agent,
        record.profileId ?? "",
        record.accountScope ?? "",
        record.window,
        record.quota,
      ])
    : record.accountScope === undefined
      ? `${record.agent}/${record.profileId ?? ""}/${record.window}`
      : JSON.stringify([record.agent, record.profileId ?? "", record.accountScope, record.window]);
const windowKey = (report: Pick<LimitRecord, "window" | "quota">) =>
  JSON.stringify([report.window, report.quota ?? ""]);
const restOf = (record: LimitRecord) => JSON.stringify({ ...record, at: undefined });

export interface UsageLimitReadingsShape {
  /** Install-keyed pseudonym for public account metadata; key never leaves Gram's own state. */
  readonly scopeFor?: (machine: string, login: string) => string;
  /** The selected local logins' current windows and gateway readings, for the meter and ledger. */
  readonly current: Effect.Effect<ReadonlyArray<LimitRecord>>;
  /** All machine/login scopes, for runtime waits. The public meter uses `current` only. */
  readonly all?: Effect.Effect<ReadonlyArray<LimitRecord>>;
  /** Select the freshly identified local login, never from an old process's events. */
  readonly selectAccount?: (
    agent: AgentKind,
    accountScope: string | undefined,
  ) => Effect.Effect<void>;
  /** Authoritative CLI snapshot: removes missing subscription windows, preserving gateway records.
   * Pass `all` (or legacy `current`) captured before the query: newer stream readings win, even in the same ms. */
  readonly replaceSubscription: (
    agent: AgentKind,
    reports: ReadonlyArray<SubscriptionLimitReport>,
    beforeQuery: ReadonlyArray<LimitRecord>,
    accountScope?: string,
  ) => Effect.Effect<void>;
  /** Takes one `usageLimit` event as it arrives; the layer feeds it every one the hub publishes. */
  readonly record: (event: UsageLimitEvent) => Effect.Effect<void>;
  /**
   * Once each time a reading was taken in, after `current` has it: a stream event's or a CLI
   * snapshot's, whether or not it changed what `current` says.
   */
  readonly changes: Stream.Stream<void>;
  /**
   * A turn on `login` (an agent's own, or a gateway profile's) that opened at `since` went through:
   * the rejections read before it no longer stop anything, so they stand as allowed, their share
   * kept. A rejection read since stays.
   */
  readonly admitted: (
    login: Pick<LimitRecord, "agent" | "profileId" | "accountScope"> & { readonly model?: string },
    since: number,
  ) => Effect.Effect<void>;
  /**
   * The subscription windows' and credit balances' kept history over the last `days`
   * (`limit-history.ts`): every reading `current` took in, downsampled into quarter hours.
   */
  readonly history: (days: LimitHistoryDays) => Effect.Effect<UsageLimitHistory>;
}

/**
 * The latest reading of each subscription limit window, per agent, login (the CLI's own or a
 * gateway profile's) and window, with the window's samples for the forecast. Stored in
 * `usage_limits` (`0027_usage_limits`), so a restart or a reload finds them, and dropped once
 * their window has reset (`limitExpiresAt`).
 */
export class UsageLimitReadings extends Context.Service<
  UsageLimitReadings,
  UsageLimitReadingsShape
>()("@gram/server/UsageLimitReadings") {
  static readonly layer: Layer.Layer<UsageLimitReadings, never, EventHub | SqlClient.SqlClient> =
    Layer.effect(
      UsageLimitReadings,
      Effect.gen(function* () {
        const hub = yield* EventHub;
        const sql = yield* SqlClient.SqlClient;
        const scopeFor = yield* makeAccountScope(sql);

        const lock = yield* Semaphore.make(1);
        const changed = yield* PubSub.unbounded<void>();
        const records = new Map<string, LimitRecord>();
        const selected = new Map<AgentKind, string | undefined>();
        const written = new Map<string, { readonly at: number; readonly rest: string }>();

        const now = yield* Clock.currentTimeMillis;
        const history = makeLimitHistory(sql);
        yield* history.prune(now);
        const rows = yield* run(
          sql<{ key: string; data: string }>`SELECT key, data FROM usage_limits`,
        );
        for (const row of rows) {
          const record = decode(row.data);
          if (record._tag === "Some" && limitCurrent(record.value, now)) {
            const key = keyOf(record.value);
            records.set(key, record.value);
            written.set(key, { at: record.value.at, rest: restOf(record.value) });
          } else {
            yield* run(sql`DELETE FROM usage_limits WHERE key = ${row.key}`);
          }
        }

        const record = (event: LimitKey & LimitReport, snapshot = false) =>
          Effect.gen(function* () {
            if (!isSubscriptionLimitWindow(event.window)) return;
            const at = yield* Clock.currentTimeMillis;
            const key = keyOf(event);
            const before = records.get(key);
            const reading = nextLimitReading(before, event, at, { snapshot });
            if (reading === undefined || reading === before) return;
            const next: LimitRecord = {
              agent: event.agent,
              ...(event.accountScope === undefined ? {} : { accountScope: event.accountScope }),
              ...(event.profileId === undefined ? {} : { profileId: event.profileId }),
              window: event.window,
              ...(event.quota === undefined ? {} : { quota: event.quota }),
              ...(event.scope === undefined ? {} : { scope: event.scope }),
              ...reading,
            };
            records.set(key, next);
            yield* history.sample(next, at);
            const last = written.get(key);
            const rest = restOf(next);
            if (last !== undefined && last.rest === rest && at - last.at < LIMIT_WRITE_EVERY_MS) {
              return;
            }
            written.set(key, { at, rest });
            yield* run(
              sql`INSERT INTO usage_limits (key, data) VALUES (${key}, ${encode(next)})
                ON CONFLICT(key) DO UPDATE SET data = excluded.data`,
            );
          });

        const current: UsageLimitReadingsShape["current"] = Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis;
          const gone = [...records].filter(([, each]) => !limitCurrent(each, at));
          for (const [key] of gone) {
            records.delete(key);
            written.delete(key);
            yield* run(sql`DELETE FROM usage_limits WHERE key = ${key}`);
          }
          return [...records.values()];
        });
        const visible = (all: ReadonlyArray<LimitRecord>) =>
          all.filter(
            (entry) =>
              entry.profileId !== undefined || entry.accountScope === selected.get(entry.agent),
          );

        yield* hub
          .internalEvents(
            (event): event is UsageLimitEvent => event.type === "usageLimit",
            "usage limits",
          )
          .pipe(
            Stream.runForEach((event) =>
              lock
                .withPermits(1)(
                  record(event).pipe(
                    Effect.andThen(
                      event.accountScope === undefined
                        ? Effect.void
                        : Effect.suspend(() =>
                            hub.publish({
                              type: "usageLimits.snapshot",
                              limits: visible([...records.values()]),
                            }),
                          ),
                    ),
                  ),
                )
                .pipe(Effect.andThen(PubSub.publish(changed, undefined))),
            ),
            Effect.forkScoped,
          );

        const replaceSubscription: UsageLimitReadingsShape["replaceSubscription"] = (
          agent,
          reports,
          beforeQuery,
          accountScope,
        ) =>
          lock
            .withPermits(1)(
              Effect.gen(function* () {
                selected.set(agent, accountScope);
                const captured = new Map(beforeQuery.map((before) => [keyOf(before), before]));
                const windows = new Set<string>(reports.map(windowKey));
                for (const [key, before] of records) {
                  if (
                    before.agent !== agent ||
                    before.profileId !== undefined ||
                    before.accountScope !== accountScope ||
                    captured.get(key) !== before
                  )
                    continue;
                  if (!windows.has(windowKey(before))) {
                    records.delete(key);
                    written.delete(key);
                    yield* run(sql`DELETE FROM usage_limits WHERE key = ${key}`);
                  }
                }
                for (const report of reports) {
                  const login = {
                    agent,
                    ...(accountScope === undefined ? {} : { accountScope }),
                    window: report.window,
                    ...(report.quota === undefined ? {} : { quota: report.quota }),
                  };
                  const before = records.get(keyOf(login));
                  if (before !== captured.get(keyOf(login))) continue;
                  yield* record({ ...login, ...report }, true);
                }
              }),
            )
            .pipe(Effect.andThen(PubSub.publish(changed, undefined)), Effect.asVoid);
        return UsageLimitReadings.of({
          scopeFor,
          current: lock.withPermits(1)(current.pipe(Effect.map(visible))),
          all: lock.withPermits(1)(current),
          selectAccount: (agent, scope) =>
            lock.withPermits(1)(
              Effect.gen(function* () {
                if (selected.has(agent) && selected.get(agent) === scope) return;
                selected.set(agent, scope);
                yield* hub.publish({
                  type: "usageLimits.snapshot",
                  limits: visible(yield* current),
                });
                yield* PubSub.publish(changed, undefined);
              }),
            ),
          record: (event) => lock.withPermits(1)(record(event)),
          replaceSubscription,
          changes: Stream.fromPubSub(changed),
          history: (days) =>
            lock.withPermits(1)(
              Clock.currentTimeMillis.pipe(Effect.flatMap((at) => history.read(days, at))),
            ),
          admitted: (login, since) =>
            lock
              .withPermits(1)(
                Effect.gen(function* () {
                  let any = false;
                  for (const [key, before] of records) {
                    if (
                      before.agent !== login.agent ||
                      (before.agent === "antigravity" &&
                        !limitAppliesToModel(before, login.model)) ||
                      before.profileId !== login.profileId ||
                      before.accountScope !== login.accountScope ||
                      before.status !== "rejected" ||
                      before.at >= since
                    )
                      continue;
                    const next: LimitRecord = { ...before, status: "allowed" };
                    records.set(key, next);
                    written.set(key, { at: next.at, rest: restOf(next) });
                    yield* run(
                      sql`UPDATE usage_limits SET data = ${encode(next)} WHERE key = ${key}`,
                    );
                    any = true;
                  }
                  if (!any) return false;
                  yield* hub.publish({
                    type: "usageLimits.snapshot",
                    limits: visible([...records.values()]),
                  });
                  return true;
                }),
              )
              .pipe(
                Effect.flatMap((any) => (any ? PubSub.publish(changed, undefined) : Effect.void)),
                Effect.asVoid,
              ),
        });
      }),
    );
}
