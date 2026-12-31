import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Clock from "effect/Clock";
import * as Cause from "effect/Cause";
import * as FiberMap from "effect/FiberMap";
import * as Duration from "effect/Duration";
import type * as Semaphore from "effect/Semaphore";
import {
  waitOnAccount,
  earlyReleaseDue,
  limitClearedBy,
  limitTurnedOver,
  holdsAccount,
  classifyLimit,
  BACKOFF_MAX_ATTEMPTS,
  backoffDelay,
  LIMIT_UNKNOWN_RESET_MS,
  LIMIT_RESUME_DELAY_MS,
  resumePlan,
  LIMIT_HELD_RECHECK_MS,
  releaseSlot,
  limitResumeInput,
  type EarlyReleases,
  type ReleaseWave,
} from "./limit-wait.ts";
import { type Runtime, locked, makeQueueItemId, type GetRuntime } from "./runtime-state.ts";
import {
  waitsUntil,
  servingThread,
  currentQuota,
  admissionKey,
  makeLimitRelease,
} from "./limit-release.ts";
import type {
  LimitWait,
  LimitCleared,
  AgentFailure,
  TurnId,
  ThreadId,
  Thread,
  ThreadNotFound,
  ThreadStatus,
  ThreadError,
} from "@gram/contracts";
import { limitDetail, limitExpiresAt } from "@gram/contracts";
import { onBackup } from "./backup-model.ts";
import { makeForgetWait } from "./limit-forget.ts";
import { type MoveToBackup, makeLimitBackup } from "./limit-backup.ts";
import type { ResumeHold, QueueHold, TurnHold } from "./turn-holds.ts";
import type { TimersShape } from "../embedding/timers.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { NotifyObservers } from "./runtime-observer.ts";
import type { UsageLimitReadingsShape } from "../usage/limit-readings.ts";

export const LIMIT_RESUME_KEY = "limit-resume";

/**
 * What limit waits read and change: the store, each account's limit history this run, the timers
 * that resume waiting threads, and the holds other services registered.
 */
export interface LimitResumeDeps {
  readonly quotaFor: (thread: Thread) => Effect.Effect<string>;
  readonly accountChanged: (thread: Thread, previous: string) => Effect.Effect<boolean>;
  readonly store: ThreadStoreShape;
  readonly runtimes: ReadonlyMap<ThreadId, Runtime>;
  readonly getRuntime: GetRuntime;
  readonly notifyObservers: NotifyObservers;
  readonly publishUpsert: (thread: Thread) => Effect.Effect<void>;
  readonly limitReadings: Option.Option<UsageLimitReadingsShape>;
  readonly limitTimers: FiberMap.FiberMap<ThreadId>;
  readonly timers: TimersShape;
  readonly limitHits: Map<string, number>;
  readonly hitResets: Map<string, number>;
  readonly earlyReleases: Map<string, EarlyReleases>;
  readonly releasing: FiberMap.FiberMap<string>;
  readonly releaseLock: Semaphore.Semaphore;
  readonly releaseWaves: Map<string, ReleaseWave>;
  readonly resumeHolds: ReadonlySet<ResumeHold>;
  readonly queueHolds: ReadonlySet<QueueHold>;
  readonly turnHolds: ReadonlySet<TurnHold>;
  readonly setStatus: (
    rt: Runtime,
    status: ThreadStatus,
    detail?: string,
    force?: boolean,
  ) => Effect.Effect<void>;
  readonly recordFailure: (
    rt: Runtime,
    failure: AgentFailure,
    detail: string,
    turnId: TurnId | undefined,
  ) => Effect.Effect<ThreadError>;
  readonly moveToBackup: MoveToBackup;
  readonly isShuttingDown: () => boolean;
  readonly syncQueue: (rt: Runtime) => Effect.Effect<void>;
  readonly drainQueue: (rt: Runtime) => Effect.Effect<void>;
  readonly pumpDeliveries: (rt: Runtime) => Effect.Effect<void>;
  readonly reopenWhenIdle: (rt: Runtime) => Effect.Effect<void>;
  readonly reopenNow: (rt: Runtime) => Effect.Effect<void>;
}

/** Limit waits and the holds on resuming them, over every thread's runtime. */
export const makeLimitResume = ({
  quotaFor,
  accountChanged,
  store,
  runtimes,
  getRuntime,
  notifyObservers,
  publishUpsert,
  limitReadings,
  limitTimers,
  timers,
  limitHits,
  hitResets,
  earlyReleases,
  releasing,
  releaseLock,
  releaseWaves,
  resumeHolds,
  queueHolds,
  turnHolds,
  setStatus,
  recordFailure,
  moveToBackup,
  isShuttingDown,
  syncQueue,
  drainQueue,
  pumpDeliveries,
  reopenWhenIdle,
  reopenNow,
}: LimitResumeDeps) => {
  const admissions = new Map<string, number>();
  const refusedHits = new Map<string, { readonly at: number; readonly evidence: boolean }>();
  const retrying = new Set<ThreadId>();
  const evidenceTried = new Set<ThreadId>();
  const askedTries = new Set<ThreadId>();
  const hitAt = (account: string): number => {
    const hit = limitHits.get(account);
    if (hit !== undefined) return hit;
    let at = -Infinity;
    for (const each of runtimes.values()) {
      const wait = each.limitWait;
      if (wait !== undefined && wait.account === account && wait.since > at) at = wait.since;
    }
    return at;
  };

  const releasable = (account: string, now: number): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (Option.isNone(limitReadings)) return false;
      if (
        account.startsWith("antigravity/") &&
        [...runtimes.values()].some(
          ({ limitWait: w }) =>
            w?.account === account &&
            w.kind === "limit" &&
            w.turnId !== undefined &&
            !w.cancelled &&
            w.cleared === undefined &&
            w.resumeAt > now,
        )
      )
        return false;
      const readings = yield* limitReadings.value.all ?? limitReadings.value.current;
      const last = earlyReleases.get(account);
      if (now < earlyReleaseDue(last) && !limitTurnedOver(readings, account, last, now)) {
        return false;
      }
      return limitClearedBy(readings, account, hitAt(account), now);
    });

  const goesAhead = (account: string, now: number, model?: string): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const admittedAt =
        model === undefined
          ? -Infinity
          : (admissions.get(admissionKey(account, model)) ?? -Infinity);
      if (admittedAt > hitAt(account)) {
        const blockingRejection =
          Option.isSome(limitReadings) &&
          (yield* limitReadings.value.all ?? limitReadings.value.current).some(
            (reading) =>
              holdsAccount(reading, account) &&
              reading.status === "rejected" &&
              (reading.agent === "antigravity"
                ? reading.at >= admittedAt
                : reading.at > admittedAt),
          );
        if (!blockingRejection) return true;
      }
      if (account.startsWith("antigravity//") || Option.isNone(limitReadings)) return false;
      const held = [...runtimes.values()].some(
        (each) =>
          each.limitWait?.account === account &&
          each.limitWait.kind === "limit" &&
          each.limitWait.cancelled !== true &&
          each.limitWait.cleared === undefined,
      );
      if (held) return yield* releasable(account, now);
      return limitClearedBy(
        yield* limitReadings.value.all ?? limitReadings.value.current,
        account,
        hitAt(account),
        now,
      );
    });

  const rejectedUntil = (account: string, now: number): Effect.Effect<number | undefined> =>
    Effect.gen(function* () {
      if (Option.isNone(limitReadings)) return undefined;
      let until: number | undefined;
      for (const record of yield* limitReadings.value.all ?? limitReadings.value.current) {
        const at =
          record.resetsAt ?? (record.quota === undefined ? undefined : limitExpiresAt(record));
        if (record.status !== "rejected" || !holdsAccount(record, account) || at === undefined)
          continue;
        if (at > now && (until === undefined || at > until)) until = at;
      }
      return until;
    });

  const limitedUntil = (
    account: string,
    now: number,
    model?: string,
  ): Effect.Effect<number | undefined> =>
    Effect.gen(function* () {
      if (yield* goesAhead(account, now, model)) return undefined;
      if (account.startsWith("antigravity//")) {
        const deadline = Math.max(
          hitResets.get(account) ?? 0,
          waitsUntil(runtimes, account, now) ?? 0,
          (yield* rejectedUntil(account, now)) ?? 0,
        );
        return deadline > now ? deadline : undefined;
      }
      return (yield* rejectedUntil(account, now)) ?? waitsUntil(runtimes, account, now);
    });

  const storeWait = (rt: Runtime, wait: LimitWait | undefined, cleared?: LimitCleared) =>
    Effect.gen(function* () {
      rt.limitWait = wait;
      const next = yield* store
        .updateThread(rt.threadId, (current) => {
          const { limitWait: _, limitCleared: note, ...rest } = current;
          if (wait !== undefined) return { ...rest, limitWait: wait };
          const kept = cleared ?? note;
          return kept === undefined ? rest : { ...rest, limitCleared: kept };
        })
        .pipe(Effect.orDie);
      yield* publishUpsert(next);
      return next;
    });

  const limitWaitOf = (
    rt: Runtime,
    failure: AgentFailure,
    detail: string,
    turnId: TurnId | undefined,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const account = yield* currentQuota(rt, store, quotaFor, detail);
      const before = rt.resumedFrom;
      const ahead = rt.earlyFrom !== undefined && rt.earlyFrom > now ? rt.earlyFrom : undefined;
      const others = waitsUntil(runtimes, account, now);
      const found = classifyLimit(
        failure,
        detail,
        now,
        account.startsWith("antigravity//")
          ? yield* limitedUntil(account, now)
          : yield* rejectedUntil(account, now),
        undefined,
        before?.resetsAt,
        ahead === undefined || failure.retryable ? others : Math.max(others ?? -Infinity, ahead),
      );
      if (found === undefined) return undefined;
      const since = before?.since ?? now;
      const interrupted = before?.turnId ?? turnId;
      const words = limitDetail(detail);
      const said = words === undefined ? {} : { detail: words };
      if (found.kind === "backoff") {
        const attempt = (before?.attempt ?? 0) + 1;
        if (attempt > BACKOFF_MAX_ATTEMPTS) {
          yield* Effect.logWarning("thread gave up backing off a rate limit").pipe(
            Effect.annotateLogs({ threadId: rt.threadId, attempts: attempt - 1 }),
          );
          return undefined;
        }
        return {
          kind: "backoff",
          account,
          ...(before?.resetsAt === undefined ? {} : { resetsAt: before.resetsAt }),
          resumeAt: now + backoffDelay(rt.threadId, attempt),
          since,
          attempt,
          ...(interrupted === undefined ? {} : { turnId: interrupted }),
          ...said,
        } satisfies LimitWait;
      }
      if (rt.earlyFrom !== undefined && retrying.has(rt.threadId)) evidenceTried.add(rt.threadId);
      const resetsAt = found.resetsAt ?? now + LIMIT_UNKNOWN_RESET_MS;
      if (account.startsWith("antigravity//") || found.resetsAt !== undefined)
        hitResets.set(account, resetsAt);
      else hitResets.delete(account);
      return {
        kind: "limit",
        account,
        resetsAt,
        resumeAt: resetsAt + LIMIT_RESUME_DELAY_MS,
        since,
        attempt: 0,
        ...(interrupted === undefined ? {} : { turnId: interrupted }),
        ...(rt.earlyFrom === undefined ? {} : { refused: now }),
        ...said,
      } satisfies LimitWait;
    });

  const enterWait = (rt: Runtime, wait: LimitWait, hit = false) =>
    Effect.gen(function* () {
      if (hit) {
        const now = yield* Clock.currentTimeMillis;
        limitHits.set(wait.account, now);
        if (wait.refused === undefined) refusedHits.delete(wait.account);
        else refusedHits.set(wait.account, { at: now, evidence: evidenceTried.has(rt.threadId) });
      }
      const thread = yield* storeWait(rt, wait);
      rt.resumedFrom = undefined;
      rt.earlyFrom = undefined;
      retrying.delete(rt.threadId);
      yield* Effect.logInfo("thread waits out a limit").pipe(
        Effect.annotateLogs({
          threadId: rt.threadId,
          kind: wait.kind,
          attempt: wait.attempt,
          resetsAt: wait.resetsAt ?? "",
        }),
      );
      yield* notifyObservers(rt.threadId, "onLimitWait", (observer) =>
        observer.onLimitWait?.(thread, wait),
      );
      if (
        hit &&
        rt.turn?.model.agent === "antigravity" &&
        rt.servingModel &&
        rt.turn.model.model !== rt.servingModel
      )
        yield* release.modelChanged(rt, thread, rt.servingModel);
    });

  const waitWithAccount = (rt: Runtime, launching = false): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (rt.limitWait !== undefined) return true;
      if (rt.admitted) return false;
      if (
        rt.turn !== undefined ||
        (!launching && !(rt.status === "idle" || rt.status === "error" || rt.status === "cold"))
      )
        return false;
      const thread = servingThread(rt, yield* store.getThread(rt.threadId).pipe(Effect.orDie));
      const account = yield* quotaFor(thread);
      if (
        rt.quota !== undefined &&
        rt.quota !== account &&
        thread.sessionSwitch === undefined &&
        (yield* accountChanged(thread, rt.quota))
      ) {
        rt.reopenOnIdle = rt.session !== undefined;
      }
      const now = yield* Clock.currentTimeMillis;
      const until = yield* limitedUntil(account, now, thread.model.model);
      if (until === undefined) return false;
      const wait: LimitWait = {
        kind: "limit",
        account,
        resetsAt: until,
        resumeAt: until + LIMIT_RESUME_DELAY_MS,
        since: now,
        attempt: 0,
      };
      const kept =
        (yield* withBackup(rt, { kind: "rateLimit", retryable: false }, "", wait, undefined)) ??
        wait;
      yield* enterWait(rt, kept);
      yield* scheduleWait(rt.threadId, kept);
      return true;
    });

  const waitUntil = (threadId: ThreadId, at: number) => timers.until(`limit:${threadId}`, at);

  const armResume = (threadId: ThreadId, at: number, now: number) =>
    FiberMap.run(
      limitTimers,
      threadId,
      release.onceDue(threadId, waitUntil(threadId, Math.max(at, now)), resumeWhenFree(threadId)),
    );

  const scheduleWait = (threadId: ThreadId, wait: LimitWait): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (wait.kind === "limit") yield* scheduleAccount(wait.account);
      if (wait.kind === "backoff" || wait.backup !== undefined)
        yield* scheduleAccount(wait.account, threadId);
    });

  const scheduleAccount = (account: string, only?: ThreadId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (only !== undefined) {
        const wait = runtimes.get(only)?.limitWait;
        if (wait !== undefined && wait.cancelled !== true)
          yield* armResume(only, wait.resumeAt, now);
        return;
      }
      const limits = (yield* store.listThreads).filter(
        (thread) =>
          thread.limitWait?.account === account &&
          thread.limitWait.kind === "limit" &&
          thread.limitWait.backup === undefined &&
          thread.limitWait.cancelled !== true,
      );
      if (limits.length === 0) return;
      const hit = limitHits.get(account) ?? -Infinity;
      const released = limits.filter(
        (thread) => thread.limitWait!.cleared !== undefined && thread.limitWait!.cleared >= hit,
      );
      const overdue = resumePlan(
        released
          .filter((thread) => thread.limitWait!.resumeAt <= now)
          .map((thread) => ({
            threadId: thread.id,
            wait: thread.limitWait!,
            orchestrator: thread.role === "orchestrator",
          })),
        now - LIMIT_RESUME_DELAY_MS,
      );
      for (const thread of released) {
        const rt = yield* getRuntime(thread.id);
        const at = overdue.get(thread.id) ?? thread.limitWait!.resumeAt;
        if (rt.limitWait !== undefined && at !== rt.limitWait.resumeAt) {
          yield* storeWait(rt, { ...rt.limitWait, resumeAt: at });
        }
        yield* armResume(thread.id, at, now);
      }
      const holding = limits.filter((thread) => !released.includes(thread));
      if (holding.length === 0) return;
      const refusal = refusedHits.get(account);
      const tried = refusal?.at === hit ? refusal : undefined;
      const named = hitResets.get(account);
      const latest = named !== undefined && named > now ? named : undefined;
      const reset =
        latest ??
        Math.max(
          ...holding.map(
            (thread) =>
              thread.limitWait!.resetsAt ?? thread.limitWait!.resumeAt - LIMIT_RESUME_DELAY_MS,
          ),
        );
      const plan = resumePlan(
        holding.map((thread) => ({
          threadId: thread.id,
          wait: thread.limitWait!,
          orchestrator: thread.role === "orchestrator",
        })),
        Math.max(reset, now - LIMIT_RESUME_DELAY_MS),
      );
      for (const thread of holding) {
        const at = plan.get(thread.id)!;
        const rt = yield* getRuntime(thread.id);
        const wait = rt.limitWait;
        const resetsAt = latest ?? wait?.resetsAt;
        if (
          wait !== undefined &&
          (at !== wait.resumeAt || wait.cleared !== undefined || resetsAt !== wait.resetsAt)
        ) {
          const { cleared: _, resetsAt: __, ...kept } = wait;
          if (wait.cleared !== undefined) retrying.delete(thread.id);
          if (wait.cleared !== undefined && tried?.evidence === true) evidenceTried.add(thread.id);
          yield* storeWait(rt, {
            ...kept,
            ...(resetsAt === undefined ? {} : { resetsAt }),
            ...(wait.cleared === undefined || tried === undefined ? {} : { refused: tried.at }),
            resumeAt: at,
          });
        }
        yield* armResume(thread.id, at, now);
      }
    }).pipe(Effect.orDie);

  const queueHeld = (rt: Runtime) =>
    Effect.gen(function* () {
      if (queueHolds.size === 0 || (rt.queue.length === 0 && rt.deliveries.size === 0)) {
        return false;
      }
      const head = rt.queue[0];
      if (
        head !== undefined &&
        head.input.origin === undefined &&
        head.input.notice === undefined &&
        !rt.noticeKeys.has(head.id)
      ) {
        return false;
      }
      return yield* queueHoldsFor(rt.threadId);
    });

  const queueHoldsFor = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if (queueHolds.size === 0) return false;
      const thread = yield* store.getThread(threadId).pipe(Effect.option);
      if (Option.isNone(thread)) return false;
      for (const hold of queueHolds) {
        if (yield* hold(thread.value).pipe(Effect.orElseSucceed(() => true))) return true;
      }
      return false;
    });

  const heldBack = (thread: Thread) =>
    Effect.gen(function* () {
      if (thread.parked) return true;
      for (const hold of resumeHolds) {
        if (yield* hold(thread).pipe(Effect.orElseSucceed(() => true))) return true;
      }
      return false;
    });

  const resumeWhenFree = (threadId: ThreadId): Effect.Effect<void> =>
    Effect.gen(function* () {
      let held = false;
      let slotted = false;
      for (;;) {
        const thread = yield* store.getThread(threadId).pipe(Effect.option);
        const wait = Option.isNone(thread) ? undefined : thread.value.limitWait;
        if (Option.isNone(thread) || wait === undefined || wait.cancelled === true) return;
        if (yield* heldBack(thread.value)) {
          held = true;
          slotted = false;
          yield* Effect.sleep(Duration.millis(LIMIT_HELD_RECHECK_MS));
          continue;
        }
        if (wait.backup !== undefined) {
          if (onBackup(thread.value)) return yield* resumeWait(threadId, false, true);
          const until = yield* carryOn(threadId, wait, wait.backup);
          if (until === undefined) return;
          yield* waitUntil(threadId, until);
          continue;
        }
        if (held && !slotted && thread.value.role !== "orchestrator") {
          slotted = true;
          const now = yield* Clock.currentTimeMillis;
          const slot = releaseSlot(releaseWaves.get(wait.account), now);
          releaseWaves.set(wait.account, slot.wave);
          if (slot.at > now) {
            yield* waitUntil(threadId, slot.at);
            continue;
          }
        }
        if (wait.account.startsWith("antigravity//")) {
          const rt = yield* getRuntime(threadId);
          const delay = yield* release.extendPoolWait(rt, thread.value);
          if (delay !== undefined) {
            yield* waitUntil(threadId, (yield* Clock.currentTimeMillis) + delay);
            continue;
          }
        }
        return yield* resumeWait(threadId);
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("limit wait resume failed").pipe(
          Effect.annotateLogs({ threadId, cause: Cause.pretty(cause) }),
        ),
      ),
    );

  const resumeWait = (
    threadId: ThreadId,
    byUser = false,
    moved = false,
  ): Effect.Effect<void, ThreadNotFound> =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const ended = yield* locked(
        rt,
        Effect.gen(function* () {
          const wait = rt.limitWait;
          if (wait === undefined || rt.closing || (wait.cancelled === true && !byUser))
            return undefined;
          const now = yield* Clock.currentTimeMillis;
          const early = wait.cleared !== undefined && !byUser;
          const ahead =
            (early || byUser) && wait.resetsAt !== undefined && wait.resetsAt > now
              ? wait.resetsAt
              : undefined;
          const retry =
            ahead !== undefined && (byUser || retrying.has(threadId) || askedTries.has(threadId));
          askedTries.delete(threadId);
          if (byUser) retrying.delete(threadId);
          if (
            wait.turnId !== undefined &&
            rt.deliveries.size === 0 &&
            !rt.queue.some((item) => rt.noticeKeys.get(item.id) === LIMIT_RESUME_KEY)
          ) {
            const id = makeQueueItemId();
            rt.queue.unshift({ id, input: limitResumeInput({ retry, early, moved }) });
            rt.noticeKeys.set(id, LIMIT_RESUME_KEY);
            rt.actors.set(id, "server");
            yield* syncQueue(rt);
          }
          const thread = yield* storeWait(
            rt,
            undefined,
            early
              ? { at: now, ...(wait.resetsAt === undefined ? {} : { resetsAt: wait.resetsAt }) }
              : undefined,
          );
          if (early || ahead !== undefined) {
            const { resetsAt: _, ...rest } = wait;
            rt.resumedFrom = rest;
          } else rt.resumedFrom = moved ? undefined : wait;
          rt.earlyFrom = ahead;
          rt.admitted = true;
          if (byUser && rt.session !== undefined) rt.reopenOnIdle = true;
          yield* Effect.logInfo("thread resumes after a limit").pipe(
            Effect.annotateLogs({ threadId, kind: wait.kind, attempt: wait.attempt }),
          );
          if (!isShuttingDown()) {
            if (rt.reopenOnIdle) yield* reopenWhenIdle(rt);
            yield* rt.queue.length > 0 || rt.launch ? drainQueue(rt) : pumpDeliveries(rt);
          }
          return { thread, wait };
        }),
      );
      if (ended === undefined) return;
      yield* notifyObservers(threadId, "onLimitWait", (observer) =>
        observer.onLimitWait?.(ended.thread, ended.wait, "resumed"),
      );
    });

  const endWaitForUser = (rt: Runtime, current?: Thread) =>
    Effect.gen(function* () {
      const wait = rt.limitWait;
      if (wait === undefined) {
        const thread = current ?? (yield* store.getThread(rt.threadId).pipe(Effect.orDie));
        if (thread.limitCleared === undefined) return;
        const updated = yield* store
          .updateThread(rt.threadId, (stored) => {
            const { limitCleared: _, ...rest } = stored;
            return rest;
          })
          .pipe(Effect.orDie);
        yield* publishUpsert(updated);
        return;
      }
      yield* FiberMap.remove(limitTimers, rt.threadId);
      const thread = yield* storeWait(rt, undefined);
      const now = yield* Clock.currentTimeMillis;
      const ahead = wait.resetsAt !== undefined && wait.resetsAt > now ? wait.resetsAt : undefined;
      const { resetsAt: _, ...rest } = wait;
      rt.resumedFrom = ahead === undefined ? wait : rest;
      rt.earlyFrom = ahead;
      retrying.delete(rt.threadId);
      rt.admitted = true;
      if (rt.session !== undefined) yield* reopenWhenIdle(rt);
      yield* notifyObservers(rt.threadId, "onLimitWait", (observer) =>
        observer.onLimitWait?.(thread, wait, "resumed"),
      );
    });

  const cancelLimitWait = (threadId: ThreadId): Effect.Effect<void, ThreadNotFound> =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      yield* FiberMap.remove(limitTimers, threadId);
      const ended = yield* locked(
        rt,
        Effect.gen(function* () {
          const kept = rt.queue.filter((item) => {
            if (rt.noticeKeys.get(item.id) !== LIMIT_RESUME_KEY) return true;
            rt.noticeKeys.delete(item.id);
            return false;
          });
          if (kept.length !== rt.queue.length) {
            rt.queue = kept;
            yield* syncQueue(rt);
          }
          const wait = rt.limitWait;
          if (wait === undefined || wait.cancelled === true) return undefined;
          yield* storeWait(rt, { ...wait, cancelled: true });
          const error = yield* recordFailure(
            rt,
            { kind: "rateLimit", retryable: wait.kind === "backoff" },
            "",
            wait.turnId,
          );
          if (rt.turn === undefined && rt.status === "idle") {
            yield* setStatus(rt, "error", error.text);
          }
          const thread = yield* store.getThread(threadId).pipe(Effect.orDie);
          return { thread, wait };
        }),
      );
      if (ended === undefined) return;
      yield* notifyObservers(threadId, "onLimitWait", (observer) =>
        observer.onLimitWait?.(ended.thread, ended.wait, "cancelled"),
      );
    });

  const turnHeld = (threadId: ThreadId): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (turnHolds.size === 0) return false;
      const thread = yield* store.getThread(threadId).pipe(Effect.option);
      if (Option.isNone(thread)) return false;
      for (const hold of turnHolds) {
        if (yield* hold(thread.value).pipe(Effect.orElseSucceed(() => true))) return true;
      }
      return false;
    });

  const finishWaitSwitch = (rt: Runtime, wait: LimitWait, saved?: Thread) =>
    Effect.gen(function* () {
      yield* FiberMap.remove(limitTimers, rt.threadId);
      rt.limitWait = undefined;
      const thread = saved ?? (yield* storeWait(rt, undefined));
      yield* notifyObservers(rt.threadId, "onLimitWait", (observer) =>
        observer.onLimitWait?.(thread, wait, "cancelled"),
      );
    });

  const dropWaitForSwitch = (rt: Runtime, account: string) =>
    Effect.gen(function* () {
      const wait =
        rt.limitWait ?? (yield* store.getThread(rt.threadId).pipe(Effect.orDie)).limitWait;
      if (wait === undefined || !waitOnAccount(wait, account)) return;
      yield* finishWaitSwitch(rt, wait);
    });

  const { withBackup, carryOn } = makeLimitBackup({
    store,
    quotaFor,
    getRuntime,
    notifyObservers,
    storeWait,
    recordFailure,
    setStatus,
    moveToBackup,
    resumeMoved: (threadId) => resumeWait(threadId, false, true),
  });

  const tries = [retrying, evidenceTried, askedTries];
  const forgetWait = makeForgetWait({ store, limitTimers, notifyObservers, tries });

  const release = makeLimitRelease({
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
  });

  return {
    hitAt,
    limitedUntil,
    dropWaitForSwitch,
    finishWaitSwitch,
    forgetWait,
    limitWaitOf,
    withBackup,
    enterWait,
    waitWithAccount,
    ...release,
    dropBackup: (rt: Runtime) =>
      Effect.gen(function* () {
        if (!rt.limitWait?.backup || rt.limitWait.cancelled) return;
        const { backup: _, ...wait } = rt.limitWait;
        yield* storeWait(rt, wait);
        yield* scheduleWait(rt.threadId, wait);
      }),
    scheduleAccount,
    scheduleWait,
    queueHeld,
    queueHoldsFor,
    resumeWait,
    endWaitForUser,
    cancelLimitWait,
    turnHeld,
  };
};

/** What `makeLimitResume` gives the rest of `ThreadRuntimes`. */
export type LimitResume = ReturnType<typeof makeLimitResume>;
