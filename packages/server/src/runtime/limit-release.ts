import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";
import type * as Semaphore from "effect/Semaphore";
import {
  accountOf,
  limitTurnedOver,
  loginEvidence,
  windowsOf,
  LIMIT_RESUME_DELAY_MS,
  resumePlan,
  releaseBatchAt,
  LIMIT_RESUME_BATCH_GAP_MS,
  type EarlyReleases,
  type ReleaseWave,
} from "./limit-wait.ts";
import { onBackup } from "./backup-model.ts";
import { type Runtime, locked, type GetRuntime } from "./runtime-state.ts";
import {
  antigravityPool,
  sessionHostOf,
  type AgentKind,
  type HostId,
  type LimitWait,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { NotifyObservers } from "./runtime-observer.ts";
import type { UsageLimitReadingsShape } from "../usage/limit-readings.ts";

/** The key of a model's admissions on an account: a turn on it went through then. */
export const admissionKey = (account: string, model: string) => JSON.stringify([account, model]);

/**
 * What ends limit waits early reads and changes: the store, each account's early releases and
 * admissions, the lock that keeps one release at a time, and the wait store and resume timers of
 * `makeLimitResume`, which owns the waits themselves.
 */
export interface LimitReleaseDeps {
  readonly finishWaitSwitch: (rt: Runtime, wait: LimitWait) => Effect.Effect<void>;
  readonly store: ThreadStoreShape;
  readonly runtimes: ReadonlyMap<ThreadId, Runtime>;
  readonly getRuntime: GetRuntime;
  readonly notifyObservers: NotifyObservers;
  readonly limitReadings: Option.Option<UsageLimitReadingsShape>;
  readonly accountChanged: (thread: Thread, previous: string) => Effect.Effect<boolean>;
  readonly earlyReleases: Map<string, EarlyReleases>;
  readonly admissions: Map<string, number>;
  readonly retrying: Set<ThreadId>;
  readonly evidenceTried: Set<ThreadId>;
  readonly askedTries: Set<ThreadId>;
  readonly releasing: FiberMap.FiberMap<string>;
  readonly releaseLock: Semaphore.Semaphore;
  readonly hitResets: Map<string, number>;
  readonly hitAt: (account: string) => number;
  readonly limitedUntil: (
    account: string,
    now: number,
    model: string,
  ) => Effect.Effect<number | undefined>;
  readonly releasable: (account: string, now: number) => Effect.Effect<boolean>;
  readonly storeWait: (rt: Runtime, wait: LimitWait) => Effect.Effect<Thread>;
  readonly armResume: (threadId: ThreadId, at: number, now: number) => Effect.Effect<unknown>;
  readonly reopenNow: (rt: Runtime) => Effect.Effect<void>;
}

const holding = (thread: Thread): boolean =>
  thread.limitWait?.kind === "limit" &&
  thread.limitWait.cancelled !== true &&
  thread.limitWait.cleared === undefined;

/**
 * Ending limit waits before their reset, each a single staggered try: on fresh readings below the
 * limit, a turn on the account (or one `loginEvidence` says may be it) that went through, a
 * change of login the CLI reports, or a joined machine's login replaced.
 */
export const makeLimitRelease = ({
  finishWaitSwitch,
  store,
  runtimes,
  getRuntime,
  notifyObservers,
  limitReadings,
  accountChanged,
  earlyReleases,
  admissions,
  retrying,
  evidenceTried,
  askedTries,
  releasing,
  releaseLock,
  hitResets,
  hitAt,
  limitedUntil,
  releasable,
  storeWait,
  armResume,
  reopenNow,
}: LimitReleaseDeps) => {
  const releaseEarly = (account: string, byTurn: string | undefined): Effect.Effect<void> =>
    releaseLock
      .withPermits(1)(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (byTurn !== undefined && !account.startsWith("antigravity//"))
            admissions.set(admissionKey(account, byTurn), now);
          let waiting = (yield* store.listThreads).filter(
            (thread) =>
              thread.limitWait?.account === account &&
              thread.limitWait.kind === "limit" &&
              thread.limitWait.cancelled !== true &&
              (byTurn === undefined ||
                (runtimes.get(thread.id)?.servingModel ?? thread.model.model) === byTurn),
          );
          if (!waiting.some((thread) => thread.limitWait!.cleared === undefined)) return;
          const changed = new Set<ThreadId>();
          if (byTurn === undefined) {
            for (const thread of waiting) {
              if (thread.sessionSwitch === undefined && (yield* accountChanged(thread, account)))
                changed.add(thread.id);
            }
            if (!(yield* releasable(account, now)))
              waiting = waiting.filter((thread) => changed.has(thread.id));
          }
          if (waiting.length === 0) return;
          if (byTurn === undefined && changed.size === 0 && Option.isSome(limitReadings)) {
            const readings = yield* limitReadings.value.all ?? limitReadings.value.current;
            const last = earlyReleases.get(account);
            const count = limitTurnedOver(readings, account, last, now) ? 0 : (last?.count ?? 0);
            earlyReleases.set(account, {
              at: now,
              count: count + 1,
              windows: windowsOf(readings, account),
            });
          }
          yield* Effect.logInfo("limit no longer applies; waits end early").pipe(
            Effect.annotateLogs({
              provider: account.split("/")[0],
              threads: waiting.length,
              byTurn: byTurn ?? "",
            }),
          );
          if (account.startsWith("antigravity//")) for (const id of changed) retrying.add(id);
          yield* letGo(waiting, now, (thread) => changed.has(thread.id));
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("limit early release failed").pipe(
            Effect.annotateLogs({ provider: account.split("/")[0], cause: Cause.pretty(cause) }),
          ),
        ),
      );

  const letGo = (
    waiting: ReadonlyArray<Thread>,
    now: number,
    reopen: (thread: Thread) => boolean,
    plan: ReadonlyMap<ThreadId, number> = resumePlan(
      waiting.map((thread) => ({
        threadId: thread.id,
        wait: thread.limitWait!,
        orchestrator: thread.role === "orchestrator",
      })),
      now - LIMIT_RESUME_DELAY_MS,
    ),
  ): Effect.Effect<void, never> =>
    Effect.gen(function* () {
      for (const each of waiting) {
        const at = plan.get(each.id)!;
        const rt = yield* getRuntime(each.id).pipe(Effect.orDie);
        const released = yield* locked(
          rt,
          Effect.gen(function* () {
            const wait = rt.limitWait;
            if (
              wait === undefined ||
              wait.kind !== "limit" ||
              wait.cancelled === true ||
              (wait.backup !== undefined &&
                (rt.turn !== undefined ||
                  rt.agentRunning ||
                  rt.status === "starting" ||
                  onBackup(each))) ||
              wait.account !== each.limitWait?.account
            ) {
              return undefined;
            }
            if (
              wait.account.startsWith("antigravity//") &&
              wait.resetsAt !== undefined &&
              wait.resetsAt <= now &&
              wait.resumeAt > now
            )
              return undefined;
            const { backup: _, ...remaining } = wait;
            const next = { ...remaining, cleared: wait.cleared ?? now, resumeAt: at };
            if (
              reopen(each) &&
              (yield* store.getThread(each.id).pipe(Effect.orDie)).sessionSwitch === undefined
            )
              rt.reopenOnIdle = rt.session !== undefined;
            return { thread: yield* storeWait(rt, next), wait: next };
          }),
        );
        if (released === undefined) continue;
        yield* armResume(each.id, at, now);
        if (each.role !== "orchestrator") {
          yield* notifyObservers(each.id, "onLimitWait", (observer) =>
            observer.onLimitWait?.(released.thread, released.wait),
          );
        }
      }
    });

  const probeOthers = (account: string, model: string, startedAt: number): Effect.Effect<void> =>
    releaseLock
      .withPermits(1)(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const waiting = (yield* store.listThreads).filter((thread) => {
            const wait = thread.limitWait;
            if (wait === undefined || !holding(thread) || thread.model.model !== model)
              return false;
            if (wait.account === account) return false;
            const evidence = loginEvidence(wait.account, account);
            if (evidence === undefined) return false;
            if (startedAt <= Math.max(wait.since, wait.refused ?? -Infinity)) return false;
            return evidence === "same" || !evidenceTried.has(thread.id);
          });
          if (waiting.length === 0) return;
          for (const thread of waiting) {
            if (loginEvidence(thread.limitWait!.account, account) === "maybe")
              retrying.add(thread.id);
          }
          yield* Effect.logInfo("a turn on another key went through; held waits try once").pipe(
            Effect.annotateLogs({ provider: account.split("/")[0], threads: waiting.length }),
          );
          yield* letGo(waiting, now, () => true);
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("limit probe failed").pipe(
            Effect.annotateLogs({ provider: account.split("/")[0], cause: Cause.pretty(cause) }),
          ),
        ),
      );

  const credentialsChanged = (host: HostId, agent: AgentKind): Effect.Effect<void> =>
    releaseLock
      .withPermits(1)(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const there = (yield* store.listThreads).filter(
            (thread) =>
              sessionHostOf(thread) === host &&
              thread.model.agent === agent &&
              thread.model.profileId === undefined &&
              thread.sessionSwitch === undefined,
          );
          const waiting = there.filter(holding);
          for (const thread of there) {
            const rt = runtimes.get(thread.id);
            if (rt === undefined || rt.session === undefined || waiting.includes(thread)) continue;
            yield* locked(
              rt,
              Effect.gen(function* () {
                if (rt.session === undefined || rt.closing || rt.reopening) return;
                if (rt.turn === undefined && (rt.status === "idle" || rt.status === "error"))
                  yield* reopenNow(rt);
                else rt.reopenOnIdle = true;
              }),
            );
          }
          if (waiting.length === 0 && there.length === 0) return;
          for (const thread of waiting) retrying.add(thread.id);
          yield* Effect.logInfo("a machine's login was replaced; its sessions reopen").pipe(
            Effect.annotateLogs({ host, agent, sessions: there.length, held: waiting.length }),
          );
          yield* letGo(waiting, now, () => true);
        }),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("login change recheck failed").pipe(
            Effect.annotateLogs({ host, agent, cause: Cause.pretty(cause) }),
          ),
        ),
      );

  let asked: ReleaseWave | undefined;
  const tryLimitWait = (threadId: ThreadId): Effect.Effect<number | undefined> =>
    releaseLock.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const thread = yield* store.getThread(threadId).pipe(Effect.orDie);
        const wait = thread.limitWait;
        if (wait === undefined || wait.cancelled === true) return undefined;
        if (wait.cleared !== undefined) return wait.resumeAt;
        const next = asked === undefined ? undefined : releaseBatchAt(asked.count, asked.start);
        if (asked === undefined || next === undefined || now >= next + LIMIT_RESUME_BATCH_GAP_MS)
          asked = { start: now, count: 0 };
        const at = Math.max(now, releaseBatchAt(asked.count, asked.start));
        asked = { start: asked.start, count: asked.count + 1 };
        askedTries.add(threadId);
        yield* letGo([thread], now, () => true, new Map([[threadId, at]]));
        return at;
      }),
    );

  const onceDue = (threadId: ThreadId, wait: Effect.Effect<void>, resume: Effect.Effect<void>) =>
    Effect.gen(function* () {
      yield* wait;
      const held = runtimes.get(threadId)?.limitWait;
      const now = yield* Clock.currentTimeMillis;
      const calledEarly =
        held?.kind === "limit" &&
        held.backup === undefined &&
        held.cleared === undefined &&
        (held.resetsAt ?? now) > now;
      if (!calledEarly) return yield* resume;
      yield* Effect.logInfo("the scheduler called before a limit's reset; trying the turn").pipe(
        Effect.annotateLogs({ threadId }),
      );
      yield* FiberMap.run(
        releasing,
        JSON.stringify(["called", threadId]),
        tryLimitWait(threadId).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("early try after a scheduler's call failed").pipe(
              Effect.annotateLogs({ threadId, cause: Cause.pretty(cause) }),
              Effect.andThen(armResume(threadId, held.resumeAt, now)),
            ),
          ),
        ),
      );
    });

  const startRelease = (account: string, byTurn?: string) =>
    FiberMap.run(releasing, account, releaseEarly(account, byTurn), {
      onlyIfMissing: byTurn === undefined,
    }).pipe(Effect.asVoid);

  const startProbe = (account: string, model: string, startedAt: number) =>
    FiberMap.run(
      releasing,
      JSON.stringify(["probe", account, model]),
      probeOthers(account, model, startedAt),
      { onlyIfMissing: true },
    ).pipe(Effect.asVoid);

  const modelChanged = (rt: Runtime, selected: Thread, reported?: string) =>
    Effect.gen(function* () {
      if (selected.model.agent !== "antigravity" || selected.model.profileId !== undefined) {
        rt.servingModel = undefined;
        return;
      }
      const confirmed = rt.session?.confirmedModel?.() ?? reported;
      rt.servingModel = antigravityPool(confirmed) ? confirmed : selected.model.model;
      const thread = servingThread(rt, selected);
      const wait = rt.limitWait;
      const account = accountOf({ ...thread.model, accountScope: rt.accountScope });
      if (rt.quota === account && (!wait || poolAccount(thread, wait.account) === wait.account))
        return;
      rt.quota = account;
      const resumed = rt.resumedFrom?.account;
      if (
        rt.admitted &&
        resumed !== undefined &&
        (resumed === account ||
          (retrying.has(rt.threadId) && poolAccount(thread, resumed) === resumed))
      )
        return;
      rt.resumedFrom = undefined;
      rt.earlyFrom = undefined;
      rt.admitted = false;
      if (!wait || wait.cancelled) return;
      const target = poolAccount(thread, wait.account);
      if (target === wait.account) return;
      if (wait.kind === "limit" && wait.cleared === undefined && wait.resetsAt !== undefined)
        hitResets.set(wait.account, Math.max(hitResets.get(wait.account) ?? 0, wait.resetsAt));
      const now = yield* Clock.currentTimeMillis;
      const until = yield* limitedUntil(target, now, thread.model.model);
      const resumeAt =
        until === undefined ? now : yield* plannedReset(store, rt.threadId, target, until);
      const next: LimitWait = {
        kind: "limit",
        account: target,
        attempt: 0,
        since: wait.since,
        resumeAt,
        ...(wait.turnId === undefined ? {} : { turnId: wait.turnId }),
        ...(until === undefined ? { cleared: now } : { resetsAt: until }),
      };
      yield* storeWait(rt, next);
      yield* armResume(rt.threadId, resumeAt, now);
    });

  const turnWentThrough = (rt: Runtime): Effect.Effect<void> =>
    Effect.gen(function* () {
      const pending = rt.limitWait;
      if (
        pending?.backup &&
        !pending.cancelled &&
        (rt.agentRunning || (rt.turn && rt.turn.id !== pending.turnId))
      )
        yield* finishWaitSwitch(rt, pending);
      retrying.delete(rt.threadId);
      evidenceTried.delete(rt.threadId);
      const current = rt.turn?.model.agent === "antigravity" ? rt.turn.model : undefined;
      const account =
        current === undefined ? rt.quota : accountOf({ ...current, accountScope: rt.accountScope });
      const turn = rt.turn;
      if (account === undefined || turn === undefined) return;
      if (rt.agent !== undefined && Option.isSome(limitReadings)) {
        yield* limitReadings.value.admitted(
          {
            agent: rt.agent,
            ...(current === undefined ? {} : { model: current.model }),
            ...(rt.accountScope === undefined ? {} : { accountScope: rt.accountScope }),
            ...(rt.profileId === undefined ? {} : { profileId: rt.profileId }),
          },
          turn.startedAt,
        );
      }
      const waits = [...runtimes.values()].flatMap((each) =>
        each.limitWait?.kind === "limit" ? [each.limitWait] : [],
      );
      const own = turn.startedAt > hitAt(account);
      if (current && own) {
        const key = admissionKey(account, current.model);
        admissions.set(key, Math.max(admissions.get(key) ?? 0, turn.startedAt));
      }
      const onAccount = own && waits.some((wait) => wait.account === account);
      if (own && !onAccount) earlyReleases.delete(account);
      const others = waits.some((wait) => wait.account !== account && wait.since < turn.startedAt);
      if (!onAccount && !others) return;
      const { model } = current ?? (yield* store.getThread(rt.threadId).pipe(Effect.orDie)).model;
      if (onAccount) yield* startRelease(account, model);
      if (others) yield* startProbe(account, model, turn.startedAt);
    });

  const watchReadings: Effect.Effect<void, never, Scope.Scope> = Effect.suspend(() =>
    Option.isNone(limitReadings)
      ? Effect.void
      : limitReadings.value.changes.pipe(
          Stream.runForEach(() =>
            Effect.forEach(
              new Set(
                [...runtimes.values()].flatMap((each) =>
                  each.limitWait?.kind === "limit" &&
                  each.limitWait.cancelled !== true &&
                  each.limitWait.cleared === undefined
                    ? [each.limitWait.account]
                    : [],
                ),
              ),
              (account) => startRelease(account),
              { discard: true },
            ),
          ),
          Effect.forkScoped,
          Effect.asVoid,
        ),
  );

  const extendPoolWait = (rt: Runtime, thread: Thread) =>
    locked(
      rt,
      Effect.gen(function* () {
        const current = rt.limitWait;
        if (
          current === undefined ||
          current.cancelled ||
          (current.cleared !== undefined &&
            (askedTries.has(thread.id) || retrying.has(thread.id))) ||
          current.account !== thread.limitWait?.account
        )
          return;
        const now = yield* Clock.currentTimeMillis;
        const account = current.account;
        const until = yield* limitedUntil(account, now, rt.servingModel ?? thread.model.model);
        if (until === undefined) return;
        const resumeAt = yield* plannedReset(store, thread.id, account, until);
        const { cleared: _, ...rest } = current;
        yield* storeWait(rt, { ...rest, kind: "limit", account, resetsAt: until, resumeAt });
        return resumeAt - now;
      }),
    );

  return {
    extendPoolWait,
    modelChanged,
    startRelease,
    credentialsChanged,
    tryLimitWait,
    onceDue,
    turnWentThrough,
    watchReadings,
  };
};

const poolAccount = (thread: Thread, previous: string) => {
  if (thread.model.agent !== "antigravity" || thread.model.profileId !== undefined) return previous;
  const scope = previous.indexOf('/"');
  return accountOf(thread.model) + (scope === -1 ? "" : previous.slice(scope));
};

const plannedReset = (store: ThreadStoreShape, id: ThreadId, account: string, reset: number) =>
  Effect.gen(function* () {
    const waiters = (yield* store.listThreads).flatMap((thread) => {
      const wait = thread.limitWait;
      if (!wait || (thread.id !== id && (!holding(thread) || wait.account !== account))) return [];
      return [{ threadId: thread.id, orchestrator: thread.role === "orchestrator", wait }];
    });
    return resumePlan(waiters, reset).get(id)!;
  });

export const currentQuota = (
  rt: Runtime,
  store: ThreadStoreShape,
  quotaFor: (thread: Thread) => Effect.Effect<string>,
  detail: string,
) =>
  Effect.gen(function* () {
    const model = rt.turn?.model;
    if (model?.agent === "antigravity" && model.profileId === undefined) {
      return accountOf({
        ...model,
        accountScope: rt.accountScope,
        ...(/\bthird-party usage limit reached\b/i.test(detail)
          ? { scope: "models" as const, quota: "3p" }
          : {}),
      });
    }
    return rt.quota ?? (yield* quotaFor(yield* store.getThread(rt.threadId).pipe(Effect.orDie)));
  });

export const servingThread = (rt: Runtime, thread: Thread): Thread =>
  thread.model.agent === "antigravity" && rt.servingModel
    ? { ...thread, model: { ...thread.model, model: rt.servingModel } }
    : thread;

export const waitsUntil = (
  runtimes: LimitReleaseDeps["runtimes"],
  account: string,
  now: number,
): number | undefined => {
  let until: number | undefined;
  for (const each of runtimes.values()) {
    const wait = each.limitWait;
    if (
      wait?.kind === "limit" &&
      wait.cancelled !== true &&
      wait.cleared === undefined &&
      wait.account === account &&
      wait.resetsAt !== undefined &&
      wait.resetsAt > now &&
      (until === undefined || wait.resetsAt > until)
    ) {
      until = wait.resetsAt;
    }
  }
  return until;
};
