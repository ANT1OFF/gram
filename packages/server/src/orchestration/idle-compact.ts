import type {
  CacheWriteSplit,
  IdleCompactKind,
  PendingWake,
  Thread,
  ThreadId,
  TurnId,
  UsageSummary,
  UserInput,
  WorkspaceId,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import type * as Scope from "effect/Scope";
import { Timers } from "../embedding/timers.ts";
import { waitingOnAutomation } from "./ledger-attention.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ComposerHold, ComposerPresenceShape } from "../runtime/composer-presence.ts";
import type {
  DeliveryRest,
  ObservedTurnEnd,
  ThreadRuntimesShape,
} from "../runtime/thread-runtimes.ts";

const IDLE_COMPACT_KEY = "idle-compact";
/** The key a waiting compaction is registered under with an outside scheduler, which wakes a stopped server for it. */
export const idleCompactTimerKey = (threadId: ThreadId) => `idle-compact:${threadId}`;
/** Below this much context compaction can't pay for itself; see `idleCompactionSaving`. */
export const IDLE_COMPACT_MIN_CONTEXT = 150_000;
const ONE_HOUR_TTL_MS = 60 * 60_000;
/** Compact this long after the anchor: five minutes before the cache entry can expire. */
export const IDLE_COMPACT_AFTER_MS = 55 * 60_000;
/** And never sooner than this after the turn ended. */
export const IDLE_COMPACT_MIN_IDLE_MS = 10 * 60_000;
/** The last moment to start: later, the compaction itself may read an expired cache. */
export const IDLE_COMPACT_LATEST_MS = ONE_HOUR_TTL_MS - 60_000;
/** While the user types or a draft waits, look again this often until `IDLE_COMPACT_LATEST_MS`. */
export const IDLE_COMPACT_RETRY_MS = 30_000;
/** The longest a stop waits on one compaction it asked for: past it, its end went unseen. */
export const IDLE_COMPACT_STOP_WAIT_MS = 10 * 60_000;
const IDLE_COMPACT_REGROWTH = 1.1;

const COST = {
  read: 0.1,
  write: 2,
  output: 5,
  after: 50_000,
  summary: 12_000,
  request: 2_000,
  returnRate: 0.97,
} as const;

/** What compacting a `contextTokens` context costs, and what a later cold wake saves by it. */
export const idleCompactionCost = (contextTokens: number) => {
  const cost = COST.read * contextTokens + COST.write * COST.request + COST.output * COST.summary;
  const saving = COST.returnRate * COST.write * (contextTokens - COST.after);
  return { cost, saving, net: saving - cost };
};

/**
 * What waking a stopped server for a compaction costs, in the same input-token equivalents: about
 * 35 minutes of a hosted server (a cold start, the compaction, and its idle time before it is
 * stopped again), priced at $0.05 and turned into tokens at a $2-per-million input price, the
 * cheapest an orchestrator's model is likely to have. docs/design/wake-to-compact.md has the
 * arithmetic.
 */
export const IDLE_COMPACT_WAKE_COST = 25_000;

/** A compaction of `contextTokens` saves more than waking a stopped server for it costs. */
export const idleCompactPaysForWake = (contextTokens: number) =>
  idleCompactionCost(contextTokens).net >= IDLE_COMPACT_WAKE_COST;

/** The TTL a turn's cache writes asked for: only an hour that nothing shorter shares is known. */
export const cacheTtlOf = (writes: CacheWriteSplit | undefined): "1h" | "5m" | undefined =>
  writes === undefined
    ? undefined
    : writes.fiveMinute > 0
      ? "5m"
      : writes.oneHour > 0
        ? "1h"
        : undefined;

const TTL_MS = { "5m": 5 * 60_000, "1h": ONE_HOUR_TTL_MS } as const;

/**
 * Epoch ms the prompt cache a turn left can first expire: its last request plus the TTL its writes
 * asked for. `undefined` while the turn runs or when the TTL isn't known.
 */
export const cacheExpiresAtOf = (
  usage: Pick<UsageSummary, "cacheWrites" | "lastRequestAt">,
): number | undefined => {
  const ttl = cacheTtlOf(usage.cacheWrites);
  return ttl === undefined || usage.lastRequestAt === undefined
    ? undefined
    : usage.lastRequestAt + TTL_MS[ttl];
};

export type IdleCompactSkip =
  | "disabled"
  | "kind"
  | "agent"
  | "noUsage"
  | "small"
  | "ttl"
  | "tooLate"
  | "idleCompaction"
  | "attempted"
  | WorkerAwaitSkip;

/**
 * Why a worker's compaction isn't worth it: nothing armed to bring it back (`notWaiting`: it
 * finished, or waits on a person, who may never come back within the hour), or a wake due while its
 * cache is still warm (`wakeFirst`), whose own turn reads the cache instead.
 */
export type WorkerAwaitSkip = "notWaiting" | "wakeFirst";

/**
 * What a worker has armed that will bring it back (`waitingOnAutomation`: a wake, a run or PR
 * monitor, an auto-merge), and when the soonest of its wakes is due at the latest.
 */
export interface WorkerAwaits {
  readonly armed: boolean;
  /** Epoch ms; absent with no wake. A wake on a PR or a condition may fire sooner. */
  readonly nextWakeAt?: number | undefined;
}

export interface IdleCompactScope {
  readonly workspaceId: WorkspaceId;
  readonly enabled: boolean;
  readonly kind: IdleCompactKind;
  readonly kinds: ReadonlyArray<IdleCompactKind>;
  /** For a worker: what it waits on. Read only for `kind: "worker"`; absent is nothing. */
  readonly awaits?: WorkerAwaits | undefined;
}

/**
 * What a worker waits on, from its thread and the wakes it set: nothing once it is archived or
 * marked completed, whatever is still armed.
 */
export const workerAwaitsOf = (
  thread: Thread,
  wakes: ReadonlyArray<PendingWake>,
): WorkerAwaits => ({
  armed:
    thread.parked !== true &&
    thread.completedAt === undefined &&
    waitingOnAutomation(thread, wakes),
  nextWakeAt: wakes.length === 0 ? undefined : Math.min(...wakes.map((wake) => wake.at)),
});

/**
 * A worker is compacted only while it waits on something armed, which makes another turn likely:
 * one that finished would pay for a summary nobody reads. A wake due by `deadline` keeps the cache
 * warm itself. An orchestrator always expects its next digest, so this holds nothing for it.
 */
export const workerAwaitSkip = (
  scope: Pick<IdleCompactScope, "kind" | "awaits">,
  deadline: number,
): WorkerAwaitSkip | undefined => {
  if (scope.kind !== "worker") return undefined;
  if (scope.awaits?.armed !== true) return "notWaiting";
  const wakeAt = scope.awaits.nextWakeAt;
  return wakeAt !== undefined && wakeAt <= deadline ? "wakeFirst" : undefined;
};

export interface IdleCompactPlan {
  /** Epoch ms to compact. */
  readonly at: number;
  /** Epoch ms after which it must not start. */
  readonly deadline: number;
  readonly contextTokens: number;
}

/**
 * When to compact the thread whose turn just ended, or why not. Pure, so every rule has a test.
 * `lastAttempt` is the context a compaction of this thread started from that didn't complete.
 */
export const planIdleCompact = (input: {
  readonly thread: Pick<Thread, "model">;
  readonly scope: IdleCompactScope | undefined;
  readonly usage: UsageSummary | undefined;
  readonly end: Pick<ObservedTurnEnd, "endedAt" | "idleCompaction">;
  readonly lastAttempt?: number | undefined;
}): IdleCompactPlan | { readonly skip: IdleCompactSkip } => {
  const { thread, scope, usage, end } = input;
  if (scope === undefined || !scope.enabled) return { skip: "disabled" };
  if (!scope.kinds.includes(scope.kind)) return { skip: "kind" };
  if (thread.model.agent !== "claude") return { skip: "agent" };
  if (end.idleCompaction !== undefined) return { skip: "idleCompaction" };
  const context = usage?.contextTokens;
  if (usage === undefined || context === undefined || usage.lastRequestAt === undefined) {
    return { skip: "noUsage" };
  }
  if (context < IDLE_COMPACT_MIN_CONTEXT) return { skip: "small" };
  if (input.lastAttempt !== undefined && context < input.lastAttempt * IDLE_COMPACT_REGROWTH) {
    return { skip: "attempted" };
  }
  if (cacheTtlOf(usage.cacheWrites) !== "1h") return { skip: "ttl" };
  const anchor = usage.lastRequestAt;
  const endedAt = end.endedAt ?? anchor;
  const at = Math.max(anchor + IDLE_COMPACT_AFTER_MS, endedAt + IDLE_COMPACT_MIN_IDLE_MS);
  const deadline = anchor + IDLE_COMPACT_LATEST_MS;
  if (at > deadline) return { skip: "tooLate" };
  const awaitSkip = workerAwaitSkip(scope, deadline);
  if (awaitSkip !== undefined) return { skip: awaitSkip };
  return { at, deadline, contextTokens: context };
};

/** Why a due compaction doesn't go now; `undefined` when nothing holds it. */
export type IdleCompactHold =
  | ComposerHold
  | "notAtRest"
  | "user"
  | "question"
  | "turn"
  | WorkerAwaitSkip;

const waitingWontLift = (hold: IdleCompactHold) =>
  hold === "turn" || hold === "user" || hold === "notWaiting" || hold === "wakeFirst";

/**
 * The runtime's word at the moment it can send: a thread wholly at rest, or what isn't. A running
 * turn, subagent or background task of the agent's own (a shell, its own monitor) holds it, as does
 * another delivery waiting (a wake firing now). A wake or a PR or run monitor Gram keeps for the
 * thread is not the agent's work and holds nothing here: what it delivers waits behind the
 * compaction's turn, which nothing steers into.
 */
export const restHold = (rest: DeliveryRest): IdleCompactHold | undefined =>
  rest.status !== "idle" || rest.background > 0 || rest.subagentsRunning || rest.waiting > 0
    ? "notAtRest"
    : undefined;

export interface IdleCompactDeps {
  readonly runtimes: Pick<ThreadRuntimesShape, "requestSystemDelivery">;
  readonly store: Pick<
    ThreadStoreShape,
    "lastTurnUsage" | "getThread" | "lastTurn" | "turnMessages"
  >;
  readonly presence: Pick<ComposerPresenceShape, "holdOf">;
  /** The thread's workspace setting and kind; `undefined` for a thread in none. */
  readonly scope: (thread: Thread) => Effect.Effect<IdleCompactScope | undefined>;
  /**
   * What the user holds of it: a paused workspace, a held worker (`user`), or an open question
   * of the thread or its workspace (`question`). Reads the store only: it runs in a delivery.
   */
  readonly held: (thread: Thread) => Effect.Effect<IdleCompactHold | undefined>;
  /** A completed compaction: the orchestrator is owed its boot context (charter, memory) again. */
  readonly compacted: (thread: Thread, scope: IdleCompactScope) => Effect.Effect<void>;
}

const log = (message: string, threadId: ThreadId, fields: Record<string, unknown> = {}) =>
  Effect.logInfo(message).pipe(Effect.annotateLogs({ threadId, ...fields }));

export interface IdleCompactor {
  readonly onTurnStart: (threadId: ThreadId) => Effect.Effect<void>;
  readonly onTurnEnd: (thread: Thread, end: ObservedTurnEnd) => Effect.Effect<void>;
  /**
   * The server started: plans the compaction the thread's last turn left owed, from the store, as
   * its end would have. One that fell due while the server was stopped goes at once, and one whose
   * deadline passed, or a last turn that was itself an idle compaction, plans nothing. Every
   * thread is asked at a start, so the turn's messages are read only where the deadline allows.
   */
  readonly resume: (thread: Thread) => Effect.Effect<void>;
  /**
   * The server is about to stop: every waiting compaction whose deadline hasn't passed goes now
   * instead of at its time, through the same holds. Answers how many threads are compacting or
   * about to, so a host that stops the server for idleness waits until it hears none.
   */
  readonly compactBeforeStop: Effect.Effect<{ readonly compacting: number }>;
}

export const makeIdleCompactor = (
  deps: IdleCompactDeps,
): Effect.Effect<IdleCompactor, never, Scope.Scope> =>
  Effect.gen(function* () {
    const clock = yield* Timers;
    const timers = yield* FiberMap.make<ThreadId>();
    const planned = new Map<ThreadId, TurnId>();
    const attempts = new Map<ThreadId, number>();
    const waiting = new Map<
      ThreadId,
      { thread: Thread; scope: IdleCompactScope; plan: IdleCompactPlan; after: TurnId }
    >();
    const asked = new Map<ThreadId, number>();

    const holdNow = (threadId: ThreadId, after: TurnId, deadline: number) =>
      Effect.gen(function* () {
        if (planned.get(threadId) !== after) return "turn" as const;
        const thread = yield* deps.store.getThread(threadId).pipe(Effect.option);
        if (thread._tag === "None") return "turn" as const;
        const scope = yield* deps.scope(thread.value);
        if (scope === undefined || !scope.enabled || !scope.kinds.includes(scope.kind)) {
          return "user" as const;
        }
        return (
          workerAwaitSkip(scope, deadline) ??
          (yield* deps.presence.holdOf(threadId)) ??
          (yield* deps.held(thread.value))
        );
      });

    const dispatch = (
      thread: Thread,
      scope: IdleCompactScope,
      plan: IdleCompactPlan,
      after: TurnId,
    ) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          Effect.sync(() => {
            waiting.delete(thread.id);
            asked.set(thread.id, now);
          }),
        ),
        Effect.andThen(
          deps.runtimes
            .requestSystemDelivery(thread.id, IDLE_COMPACT_KEY, {
              build: (_turnId, rest) =>
                Effect.gen(function* () {
                  const now = yield* Clock.currentTimeMillis;
                  const hold =
                    now > plan.deadline
                      ? "late"
                      : (restHold(rest) ?? (yield* holdNow(thread.id, after, plan.deadline)));
                  if (hold !== undefined) {
                    yield* log("idle compaction dropped at send", thread.id, { hold });
                    planned.delete(thread.id);
                    asked.delete(thread.id);
                    return undefined;
                  }
                  const input: UserInput = {
                    text: "/compact",
                    wordsFrom: [],
                    notice: {
                      kind: "idleCompact",
                      contextTokens: plan.contextTokens,
                      workspaceId: scope.workspaceId,
                    },
                  };
                  attempts.set(thread.id, plan.contextTokens);
                  return input;
                }),
              accepted: () =>
                log("idle compaction started", thread.id, { context: plan.contextTokens }),
              failed: (_turnId, reason) =>
                Effect.sync(() => {
                  planned.delete(thread.id);
                  asked.delete(thread.id);
                }).pipe(Effect.andThen(log("idle compaction not sent", thread.id, { reason }))),
            })
            .pipe(Effect.catchCause(() => Effect.sync(() => asked.delete(thread.id)))),
        ),
      );

    const arm = (
      thread: Thread,
      scope: IdleCompactScope,
      plan: IdleCompactPlan,
      after: TurnId,
      wakesServer = idleCompactPaysForWake(plan.contextTokens),
    ) =>
      Effect.gen(function* () {
        if (wakesServer) yield* clock.until(idleCompactTimerKey(thread.id), plan.at);
        else {
          const now = yield* Clock.currentTimeMillis;
          yield* Effect.sleep(Math.max(0, plan.at - now));
        }
        for (;;) {
          const hold = yield* holdNow(thread.id, after, plan.deadline);
          if (hold === undefined) return yield* dispatch(thread, scope, plan, after);
          if (waitingWontLift(hold)) {
            yield* log("idle compaction skipped", thread.id, { hold });
            waiting.delete(thread.id);
            return;
          }
          const at = yield* Clock.currentTimeMillis;
          if (at + IDLE_COMPACT_RETRY_MS > plan.deadline) {
            yield* log("idle compaction skipped", thread.id, { hold, reason: "deadline" });
            planned.delete(thread.id);
            waiting.delete(thread.id);
            return;
          }
          yield* Effect.sleep(IDLE_COMPACT_RETRY_MS);
        }
      });

    const planAfter = (
      thread: Thread,
      scope: IdleCompactScope | undefined,
      end: Pick<ObservedTurnEnd, "turnId" | "endedAt" | "idleCompaction">,
    ) =>
      Effect.gen(function* () {
        const usage = yield* deps.store.lastTurnUsage(thread.id);
        const plan = planIdleCompact({
          thread,
          scope,
          usage,
          end,
          lastAttempt: attempts.get(thread.id),
        });
        const late = !("skip" in plan) && (yield* Clock.currentTimeMillis) > plan.deadline;
        if ("skip" in plan || late || scope === undefined) {
          if ("skip" in plan && plan.skip !== "disabled" && plan.skip !== "agent") {
            yield* Effect.logDebug("idle compaction not planned").pipe(
              Effect.annotateLogs({ threadId: thread.id, skip: plan.skip }),
            );
          }
          return;
        }
        planned.set(thread.id, end.turnId);
        waiting.set(thread.id, { thread, scope, plan, after: end.turnId });
        yield* FiberMap.run(timers, thread.id, arm(thread, scope, plan, end.turnId));
      });

    return {
      onTurnStart: (threadId) =>
        Effect.gen(function* () {
          planned.delete(threadId);
          waiting.delete(threadId);
          yield* FiberMap.remove(timers, threadId);
        }),
      compactBeforeStop: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const going = new Set<ThreadId>();
        for (const [threadId, entry] of waiting) {
          if (now > entry.plan.deadline) {
            waiting.delete(threadId);
            continue;
          }
          const hold = yield* holdNow(threadId, entry.after, entry.plan.deadline);
          if (hold !== undefined) {
            if (!waitingWontLift(hold)) {
              yield* FiberMap.run(
                timers,
                threadId,
                arm(entry.thread, entry.scope, entry.plan, entry.after, false),
              );
            }
            continue;
          }
          going.add(threadId);
          const plan = { ...entry.plan, at: now };
          waiting.set(threadId, { ...entry, plan });
          yield* FiberMap.run(timers, threadId, arm(entry.thread, entry.scope, plan, entry.after));
        }
        const recent = [...asked].filter(([, at]) => now - at < IDLE_COMPACT_STOP_WAIT_MS);
        const compacting = new Set([...going, ...recent.map(([id]) => id)]).size;
        if (compacting > 0) {
          yield* Effect.logInfo("idle compactions before a stop").pipe(
            Effect.annotateLogs({ compacting }),
          );
        }
        return { compacting };
      }),
      onTurnEnd: (thread, end) =>
        Effect.gen(function* () {
          yield* FiberMap.remove(timers, thread.id);
          planned.delete(thread.id);
          waiting.delete(thread.id);
          asked.delete(thread.id);
          const scope = yield* deps.scope(thread);
          if (end.idleCompaction !== undefined) {
            if (end.idleCompaction === "completed") {
              attempts.delete(thread.id);
              if (scope !== undefined) yield* deps.compacted(thread, scope);
            }
            yield* log("idle compaction ended", thread.id, { outcome: end.idleCompaction });
          }
          yield* planAfter(thread, scope, end);
        }),
      resume: (thread) =>
        Effect.gen(function* () {
          if (planned.has(thread.id) || asked.has(thread.id)) return;
          if (thread.model.agent !== "claude") return;
          const usage = yield* deps.store.lastTurnUsage(thread.id);
          if (usage?.lastRequestAt === undefined) return;
          const deadline = usage.lastRequestAt + IDLE_COMPACT_LATEST_MS;
          if ((yield* Clock.currentTimeMillis) > deadline) return;
          const last = yield* deps.store.lastTurn(thread.id);
          if (last === undefined || last.endedAt === undefined) return;
          const messages = yield* deps.store.turnMessages(thread.id, last.id);
          const compaction = messages.some((message) =>
            message.parts.some((part) => part.type === "data-idle-compact"),
          );
          const scope = yield* deps.scope(thread);
          yield* planAfter(thread, scope, {
            turnId: last.id,
            endedAt: last.endedAt,
            ...(compaction ? { idleCompaction: "unknown" as const } : {}),
          });
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("idle compaction not resumed").pipe(
              Effect.annotateLogs({ threadId: thread.id, cause: Cause.pretty(cause) }),
            ),
          ),
        ),
    };
  });
