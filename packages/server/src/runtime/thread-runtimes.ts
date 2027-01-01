import { PAUSE_STOP_TEXT, type AgentSession, type AppToolRegistryPort } from "@gram/agents";
import {
  type RequestId,
  type QueueItemId,
  type ThreadId,
  type TurnId,
  InterruptHung,
  InvalidState,
  NotFound,
  type ModelRef,
  type GitError,
  type Thread,
  LOCAL_HOST_ID,
  type ThreadNotFound,
  type ThreadSummary,
  type WorktreeDirty,
  sessionHostOf,
  listedRow,
  profileAllowsModel,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import { gramSays } from "./user-input.ts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Option from "effect/Option";
import { PathProbe, Proc, samePath } from "@gram/git";
import { McpTokens, mcpEndpointWith } from "../app-tools/mcp-tokens.ts";
import { SharedProxyTokens, sharedThroughProxyWith } from "../connectors/shared-proxy-tokens.ts";
import { ServerConfig } from "../config.ts";
import { TurnActivity } from "./turn-activity.ts";
import { makeCostLedger } from "./cost-ledger.ts";
import { stillToSend } from "./queued-as.ts";
import { takeUpKeptSessions } from "./take-up-kept.ts";
import { ClaudeAiSeen } from "../connectors/claude-ai-seen.ts";
import { HttpServer } from "../platform/unstable.ts";
import { EventHub } from "../events/event-hub.ts";
import { ThreadPlans } from "../plans/service.ts";
import { ThreadWaits } from "../waits/service.ts";
import { type SnapshotItems, threadSnapshots } from "./thread-snapshots.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ActivityTracker } from "./activity.ts";
import { makeSideChats } from "./side-chats.ts";
import type { AgentHosts } from "./agent-hosts.ts";
import { restoreGateOf, WorkerHosts } from "../host/worker-host.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { connectorsAsked } from "../host/session-connectors.ts";
import { worktreeHooksOn } from "../host/worktree-hooks.ts";
import { makeWorktreeActivations, makeWarmWorktreeWake } from "./worktree-activations.ts";
import { makeClaimStop } from "./claim-stop.ts";
import { makeIdleDelivery } from "./idle-delivery.ts";
import { makeAccountScopes } from "./account-scopes.ts";
import { ephemeralAccountScope } from "../usage/account-scope.ts";
import { ownedRuntimes } from "./owned-runtimes.ts";
import { asRecorded, fromStored, type StoredActor } from "../host/ownership.ts";
import { mayWriteIn } from "../host/workspace-owner.ts";
import { type CheckoutService, TurnHooks } from "./hooks.ts";
import { turnsHere } from "./turns-here.ts";
import { BACKUP_TEXT, accountOf, type EarlyReleases, type ReleaseWave } from "./limit-wait.ts";
import { makeRateLimitGate } from "./rate-limits.ts";
import { UsageLimitReadings } from "../usage/limit-readings.ts";
import { RETRIES_EXHAUSTED, restsOnModelUntil, withoutModelError } from "./thread-error.ts";
import type { CloseThreadOptions, ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import type { ThreadEdit, ThreadEditWrite } from "./thread-edit.ts";
import { bootRecordsHere, closeAtBoot, endCutTurns } from "./cut-at-boot.ts";
import { detachingOutOfSight, makeNoteOutward, whileRunning } from "./outward-chunks.ts";
import { browserNotReady, browserServersOf } from "./browser-status.ts";

const BROWSER_READY_TIMEOUT = Duration.seconds(3);
import { makeDurableWork } from "../durable-work.ts";
import type { RuntimeObserver } from "./runtime-observer.ts";
import { makeSessionPolicy } from "./session-policy.ts";
import type { ResumeHold, QueueHold, TurnHold } from "./turn-holds.ts";
import { makeSessionRestarts, makeRestartMethods } from "./session-restarts.ts";
import { makeRelocate } from "./relocate.ts";
import { makeKeptCards } from "./kept-cards.ts";
import { KeptSessions } from "./kept-sessions.ts";
import { bringAttachments, ObjectStore } from "../embedding/object-store.ts";
import { makePastMethods } from "./thread-points.ts";
import { makeResumePlans } from "./history-plans.ts";
import {
  type ServerApprovalRequest,
  makeServerApprovals,
  makeApprovalMethods,
} from "./server-approvals.ts";
import { retryFacts, RETRY_DEADLINE } from "./retrying.ts";
import {
  type Turn,
  type StopClaim,
  stopHeld,
  type Runtime,
  BUSY,
  makeTurnId,
  locked,
  evictable,
  onlyWaits,
  failedAtRest,
  NOTHING_RUNNING,
  guarded,
  replyOf,
  type GetRuntime,
} from "./runtime-state.ts";
import { makeFeedWriter, makeFeedMethods, unsettledIn } from "./feed-writer.ts";
import { makeWorkingThreads } from "./working-threads.ts";
import { makeStartFreshOn } from "./fresh-on.ts";
import { makeFactsOf } from "./thread-facts.ts";
import { makeLimitMethods } from "./limit-methods.ts";
import { retoldContextOf } from "./recent-turns.ts";
import { onBackup } from "./backup-model.ts";
import { LIMIT_RESUME_KEY, makeLimitResume } from "./limit-resume.ts";
import { makeTurnLifecycle } from "./turn-lifecycle.ts";
import { makeMessageQueue, makeQueueMethods, sentSince } from "./message-queue.ts";
import { unreadInputOf } from "./unread-input.ts";
import { makeThreadLifecycle, makeCloseMethods } from "./thread-lifecycle.ts";
import { checkFastSelection, resolveThreadModelSwitch } from "./model-slots.ts";
import { makeAgentEvents } from "./agent-events.ts";
import { SHARED_NAMED_STEER_WAIT, sessionFolder, SharedFolders } from "../shared/shared-folders.ts";
import { DecisionHook } from "../embedding/decision-hook.ts";
import { Timers } from "../embedding/timers.ts";
import { EventSink } from "../embedding/event-sink.ts";
import { makeHookedRequests } from "../embedding/hooked-requests.ts";
import { makeSessionSwitch, makeSwitchMethods } from "./session-switch.ts";
import { AGENT_NAMES } from "./agent-names.ts";
import { makeAgentSwitch } from "./agent-switch.ts";
import { checkProfileModel } from "./profile-checks.ts";
import { confirmSelection, selectableModels } from "./model-efforts.ts";
import { makeSessions } from "./session-lifecycle.ts";
import type { InputUndelivered } from "./undelivered.ts";

const SUMMARY_LOCK_WAIT_MS = 200;

export {
  type CreateThreadInput,
  type ClaimGuard,
  type CloseThreadOptions,
  type RewindPlan,
  type ForkPlan,
  type ForkOptions,
  type JoinQueued,
  type JoinResult,
  type NoticeResult,
  type ThreadRuntimesShape,
} from "./thread-runtimes-shape.ts";
export {
  type SystemDeliveryFailure,
  type DeliveryRest,
  type SystemDelivery,
} from "./system-delivery.ts";
export { type ObservedTurnEnd, type RuntimeObserver } from "./runtime-observer.ts";
export { type SessionPolicy, type SessionPolicyPort } from "./session-policy.ts";
export { type ResumeHold, type QueueHold, type TurnHold } from "./turn-holds.ts";
export {
  type McpConfigChange,
  mcpChangeReaches,
  type RestartReadiness,
  restartReady,
  isRestartMarker,
  BACKGROUND_SETTLE,
} from "./session-restarts.ts";
export { beforeHandoff } from "./history-plans.ts";
export { type ServerApprovalAnswer } from "./server-approvals.ts";
export { retryFacts, RETRY_DEADLINE } from "./retrying.ts";
export { RESUME_MAX_MESSAGES, BACKGROUND_OUTPUT_CHARS } from "./runtime-state.ts";

/** What a paused agent is told: its closed tool gate's refusal, or with no gate, steered in. */
export { PAUSE_STOP_TEXT };

export class ThreadRuntimes extends Context.Service<ThreadRuntimes, ThreadRuntimesShape>()(
  "@gram/server/ThreadRuntimes",
) {
  /**
   * With the plan writer the runtimes store agent plans through, which other services use too, and
   * the writer of what waits on the user, whose items the summaries carry.
   */
  static readonly layer: Layer.Layer<
    ThreadRuntimes | ThreadPlans | ThreadWaits | TurnActivity,
    never,
    ThreadStore | EventHub | WorkerHosts | ServerConfig | TurnHooks
  > = Layer.effect(
    ThreadRuntimes,
    Effect.suspend(() => make),
  ).pipe(
    Layer.provideMerge(Layer.mergeAll(ThreadPlans.layer, ThreadWaits.layer, TurnActivity.layer)),
  );

  /**
   * `layer` on this machine's host alone, for tests: built from the agent hosts and checkout
   * service, and whichever of the host's other parts the test layer provides.
   */
  static readonly layerOnLocalHost: Layer.Layer<
    ThreadRuntimes | ThreadPlans | ThreadWaits | TurnActivity | WorkerHosts,
    never,
    ThreadStore | EventHub | AgentHosts | ServerConfig | TurnHooks | CheckoutService
  > = ThreadRuntimes.layer.pipe(Layer.provideMerge(WorkerHosts.layerLocalForTests));
}

interface InFlightSend {
  readonly rt: Runtime;
  readonly published?: boolean;
}

interface Handover<E> {
  readonly started: Exit.Exit<void, E>;
  readonly refused?: true;
}

const otherAgentRefusal = (
  threadId: ThreadId,
  current: ModelRef,
  next: ModelRef,
): InvalidState | undefined =>
  next.agent === current.agent
    ? undefined
    : new InvalidState({
        threadId,
        message: `${next.model} is a ${AGENT_NAMES[next.agent]} model and this thread runs in ${AGENT_NAMES[current.agent]}. A model change stays on the thread's agent.`,
      });

const readWithoutWaitingOutTheLock = <A>(rt: Runtime, read: Effect.Effect<A>) =>
  locked(rt, read).pipe(
    Effect.timeoutOrElse({ duration: SUMMARY_LOCK_WAIT_MS, orElse: () => read }),
  );

const make = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const hub = yield* EventHub;
  const plans = yield* ThreadPlans;
  const waits = yield* ThreadWaits;
  const turnActivity = yield* TurnActivity;
  const workerHosts = yield* WorkerHosts;
  const remoteHosts = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts));
  const { sessions: hosts, checkouts, git } = workerHosts.placed;
  const limitReadings = yield* Effect.serviceOption(UsageLimitReadings);
  const accountScopes = makeAccountScopes(
    workerHosts.local.sessions,
    yield* store.listThreads,
    Option.isSome(limitReadings) && limitReadings.value.scopeFor !== undefined
      ? limitReadings.value.scopeFor
      : ephemeralAccountScope(),
    (thread) => workerHosts.get(sessionHostOf(thread)).pipe(Effect.map((host) => host.sessions)),
    (account) => startRelease(account),
  );
  const { scopeFor: accountScopeFor, quotaFor } = accountScopes;
  const config = yield* ServerConfig;
  const hookProc = Option.getOrUndefined(yield* Effect.serviceOption(Proc));
  const hookPath = Option.getOrUndefined(yield* Effect.serviceOption(PathProbe));
  const worktreeWakes = yield* FiberMap.make<ThreadId>();
  const hooks = yield* turnsHere(yield* TurnHooks, store, workerHosts);
  const sessions = yield* FiberMap.make<ThreadId>();
  let shuttingDown = false;
  const switchGenerations = new Map<ThreadId, string>();
  const switchConfigLock = yield* Semaphore.make(1);
  let shutdownFailed = false;
  const idleTimers = yield* FiberMap.make<ThreadId>();
  const quietTimers = yield* FiberMap.make<ThreadId>();
  const reopens = yield* FiberMap.make<ThreadId>();
  const restartChecks = yield* FiberMap.make<ThreadId>();
  const folderStops = yield* FiberMap.make<ThreadId>();
  const recoveries = yield* FiberMap.make<ThreadId, void, never>();
  const closes = yield* FiberMap.make<
    ThreadId,
    void,
    ThreadNotFound | GitError | WorktreeDirty | InvalidState
  >();
  const runningCloses = new Map<
    ThreadId,
    {
      readonly fiber: Fiber.Fiber<void, ThreadNotFound | GitError | WorktreeDirty | InvalidState>;
      readonly options: CloseThreadOptions;
    }
  >();
  const closeLock = yield* Semaphore.make(1);
  const closeReleases = yield* FiberSet.make();
  const seenConnectors = yield* ClaudeAiSeen;
  const recordSeen = yield* FiberSet.makeRuntime();
  const rateLimitShown = makeRateLimitGate();
  const serverRequests = new Map<RequestId, ServerApprovalRequest>();
  const serverApprovalOrigins = new Map<RequestId, ThreadId>();
  const activityTimers = yield* FiberMap.make<ThreadId>();
  const retryDeadlines = yield* FiberMap.make<ThreadId>();
  const retryStops = yield* FiberMap.make<ThreadId>();
  const limitTimers = yield* FiberMap.make<ThreadId>();
  const timers = yield* Timers;
  const decisions = Option.getOrUndefined(yield* Effect.serviceOption(DecisionHook));
  const sharedFolders = Option.getOrUndefined(yield* Effect.serviceOption(SharedFolders));
  const objects = yield* ObjectStore;
  const eventSink = Option.getOrUndefined(yield* Effect.serviceOption(EventSink));
  const hooked = makeHookedRequests();
  const outliving = yield* FiberSet.make();
  const outlive = <A>(run: Effect.Effect<A>) => FiberSet.run(outliving, run);
  const resumeHolds = new Set<ResumeHold>();
  const queueHolds = new Set<QueueHold>();
  const turnHolds = new Set<TurnHold>();
  const releaseWaves = new Map<string, ReleaseWave>();
  const limitHits = new Map<string, number>();
  const hitResets = new Map<string, number>();
  const earlyReleases = new Map<string, EarlyReleases>();
  const releasing = yield* FiberMap.make<string>();
  const releaseLock = yield* Semaphore.make(1);
  const runtimes = new Map<ThreadId, Runtime>();
  if (eventSink !== undefined) yield* eventSink.setStreaming(unsettledIn(runtimes));
  const registryLock = yield* Semaphore.make(1);
  let appTools: AppToolRegistryPort | undefined;
  const observers = new Set<RuntimeObserver>();
  const callbacks = yield* Queue.unbounded<Effect.Effect<void>>();
  yield* Queue.take(callbacks).pipe(
    Effect.flatMap((callback) => callback),
    Effect.forever,
    Effect.forkScoped,
  );
  const dispatch = (threadId: ThreadId, what: string, callback: Effect.Effect<void>) =>
    Queue.offer(callbacks, guarded(threadId, what, callback)).pipe(Effect.asVoid);
  const notifyObservers = (
    threadId: ThreadId,
    name: keyof RuntimeObserver,
    call: (observer: RuntimeObserver) => Effect.Effect<void> | undefined,
  ) =>
    Effect.forEach(
      [...observers],
      (observer) => {
        const callback = call(observer);
        return callback === undefined
          ? Effect.void
          : dispatch(threadId, `runtime observer ${name}`, callback);
      },
      { discard: true },
    );

  const {
    policyFor,
    modeAfterSwitch,
    switchHandoff,
    methods: policyMethods,
    ...admission
  } = makeSessionPolicy({ store, decisions });
  const mcpTokens = yield* Effect.serviceOption(McpTokens);
  const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
  const mcpEndpoint = mcpEndpointWith(mcpTokens, httpServer);
  const proxyTokens = yield* Effect.serviceOption(SharedProxyTokens);
  const sharedThroughProxyFor = sharedThroughProxyWith(proxyTokens, httpServer);

  const kept = Option.getOrUndefined(yield* Effect.serviceOption(KeptSessions)) ?? KeptSessions.off;
  const { continuationBudget, cutRecord, outwardTurns, keptAnswers } = yield* bootRecordsHere;
  const {
    closed: cutOff,
    told: cutAtBoot,
    keptCards: cardsKept,
  } = yield* closeAtBoot(store, cutRecord, kept.survivors, config.eventSink !== undefined);
  const detachKept = detachingOutOfSight(kept, outwardTurns);
  const withdrawn = yield* store.deleteQueuedMessages();
  if (withdrawn > 0) {
    yield* Effect.logInfo("withdrew messages the previous run never sent").pipe(
      Effect.annotateLogs({ messages: withdrawn }),
    );
  }
  yield* endCutTurns(store, hooks, cutOff);

  const getRuntime: GetRuntime = (threadId) =>
    Effect.suspend(() => {
      const existing = runtimes.get(threadId);
      if (existing !== undefined) return Effect.succeed(existing);
      return registryLock.withPermits(1)(
        Effect.gen(function* () {
          const raced = runtimes.get(threadId);
          if (raced !== undefined) return raced;
          const thread = yield* store.getThread(threadId);
          const usage = yield* store.lastTurnUsage(threadId);
          const listed = yield* stillToSend(store, thread);
          const stored: Array<(typeof listed)[number]> = [];
          for (const item of listed) {
            const may = yield* asRecorded(fromStored(item.actor))(
              mayWriteIn(store, workerHosts.ownerOf, threadId),
            );
            if (may) stored.push(item);
            else
              yield* Effect.logWarning("a queued input not sent: its writer may not reach it").pipe(
                Effect.annotateLogs({ threadId, itemId: item.id }),
              );
          }
          if (stored.length !== listed.length) yield* store.putQueue(threadId, stored);
          const noticeKeys = new Map<QueueItemId, string>();
          const actors = new Map<QueueItemId, StoredActor>();
          for (const item of stored) {
            if (item.noticeKey !== undefined) noticeKeys.set(item.id, item.noticeKey);
            if (item.actor !== undefined) actors.set(item.id, item.actor);
          }
          const rt: Runtime = {
            threadId,
            lock: yield* Semaphore.make(1),
            feedLock: yield* Semaphore.make(1),
            status: "cold",
            session: undefined,
            sessionBrowser: false,
            quota: undefined,
            profileId: undefined,
            limitWait: thread.limitWait,
            resumedFrom: undefined,
            admitted: false,
            capabilities: undefined,
            identity: undefined,
            usage,
            cost: makeCostLedger(usage?.costUsd),
            cwd: undefined,
            queue: stored.map((item) => {
              const { noticeKey, actor: _actor, ...queued } = item;
              return noticeKey === undefined || queued.input.author !== undefined
                ? queued
                : { ...queued, input: { ...queued.input, author: "server" as const } };
            }),
            launch: undefined,
            inFlight: undefined,
            queuedAt: new Map(),
            noticeKeys,
            actors,
            turn: undefined,
            open: new Map(),
            remoteCalls: new Set(),
            stopAtBoundary: undefined,
            touchedRemote: false,
            seq: 0,
            stopping: undefined,
            closing: false,
            reserved: false,
            endedReason: undefined,
            agentKilled: false,
            restartedMachine: undefined,
            lostMachine: undefined,
            machineRestart: undefined,
            stopAsked: undefined,
            reopenOnIdle: false,
            restartMarker: undefined,
            lostSession: undefined,
            pendingRestart: undefined,
            tasksEndedAt: undefined,
            agentRunning: false,
            reopening: false,
            deliveries: new Map(),
            carrying: undefined,
            noteHeard: undefined,
            retrying: false,
            agent: undefined,
            activity: new ActivityTracker(),
            background: [],
            backgroundOutput: new Map(),
            lapsedConnectors: [],
            lastProgressAt: 0,
            lastTool: undefined,
            runningTools: new Set(),
            toolTimes: new Map(),
            steerSplit: undefined,
            splitReplies: new Map(),
            quiet: undefined,
            compaction: undefined,
            activityPublished: undefined,
            activityPublishedAt: 0,
          };
          if (
            (thread.agentSessionId === undefined &&
              (yield* store.lastTurn(threadId)) !== undefined) ||
            onBackup(thread) ||
            stored.some(
              (item) => item.noticeKey === LIMIT_RESUME_KEY && item.input.text === BACKUP_TEXT,
            )
          )
            rt.lostSession = yield* retoldContextOf(store, rt, thread.model.agent);
          runtimes.set(threadId, rt);
          return rt;
        }),
      );
    });

  const {
    publishMessage,
    replaceFeed,
    withdrawMessage,
    appendChunkLocked,
    flushUnsaved,
    storedReplies,
    appendChunk,
    appendDataPart,
    closeOpenMessages,
    stampTurnEnd,
    closeLanes,
  } = makeFeedWriter({
    store,
    hub,
    notifyObservers,
    searchRefreshes: yield* FiberMap.make<string>(),
  });

  const restoreGate =
    remoteHosts === undefined
      ? undefined
      : (thread: Thread) => restoreGateOf(remoteHosts.stops, sessionHostOf(thread), thread.id);
  const {
    settleDelivery,
    noteDeliveryStart,
    settleNote,
    failPendingDeliveries,
    setStatus,
    failUnavailable,
    failUndelivered,
    keepError,
    recordFailure,
    publishFailure,
    scheduleActivity,
    publishUpsert,
    stopSession,
    startIdleTimer,
    cancelIdleTimer,
    clearQuiet,
    finishTurn,
    openTurn,
    markRunning,
    markSessionUsed,
  } = makeTurnLifecycle({
    turnActivity,
    store,
    hub,
    config,
    hooks,
    checkouts,
    waits,
    sessions,
    idleTimers,
    quietTimers,
    activityTimers,
    observers,
    notifyObservers,
    dispatch,
    publishMessage,
    appendDataPart,
    closeOpenMessages,
    stampTurnEnd,
    setRetrying: (rt, retrying, detail) => setRetrying(rt, retrying, detail),
    clearPendingRequests: (rt, reason, keep) =>
      clearPendingRequests(rt, reason, keep ? "heldAndHelpers" : undefined),
    withdrawKeptCards: (threadId, how) =>
      how === "withAnswers" ? keptCards.drop(threadId) : keptCards.withdraw(threadId),
    keepLooking: (rt) => keepLooking(rt),
    restoreGate,
    outward: whileRunning(outwardTurns, () => shuttingDown),
    ...(remoteHosts === undefined
      ? {}
      : {
          awayMachine: (thread: Thread, stopping = false) => {
            const id = sessionHostOf(thread);
            if (id === LOCAL_HOST_ID) return undefined;
            const machine = remoteHosts.machines.get(id);
            return machine === undefined || (!stopping && remoteHosts.origin(id) !== undefined)
              ? undefined
              : machine.name;
          },
        }),
  });
  const setRetrying = (rt: Runtime, retrying: boolean, detail?: string) =>
    Effect.gen(function* () {
      if (rt.retrying === retrying) return;
      rt.retrying = retrying;
      const turnId = rt.turn?.id;
      if (retrying && turnId !== undefined) {
        yield* FiberMap.run(
          retryDeadlines,
          rt.threadId,
          Effect.sleep(config.retryDeadline ?? RETRY_DEADLINE).pipe(
            Effect.andThen(
              FiberMap.run(retryStops, rt.threadId, giveUpRetrying(rt, turnId), {
                onlyIfMissing: true,
              }),
            ),
          ),
        );
      } else {
        yield* FiberMap.remove(retryDeadlines, rt.threadId);
      }
      yield* Effect.logInfo(retrying ? "thread started retrying" : "thread stopped retrying").pipe(
        Effect.annotateLogs({
          threadId: rt.threadId,
          agent: rt.agent,
          ...(detail === undefined ? {} : retryFacts(rt.agent, detail)),
        }),
      );
      yield* notifyObservers(rt.threadId, "onRetrying", (observer) =>
        observer.onRetrying?.(rt.threadId, retrying),
      );
    });

  const limits = makeLimitResume({
    quotaFor,
    accountChanged: accountScopes.changed,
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
    moveToBackup: (threadId, { why, effort, ...backup }) =>
      startFreshOn(
        threadId,
        { ...backup, ...(effort === undefined ? {} : { variant: effort }) },
        why,
      ),
    isShuttingDown: () => shuttingDown,
    syncQueue: (rt) => syncQueue(rt),
    drainQueue: (rt) => drainQueue(rt),
    pumpDeliveries: (rt) => pumpDeliveries(rt),
    reopenWhenIdle: (rt) => reopenWhenIdle(rt),
    reopenNow: (rt) => reopenNow(rt),
  });

  const {
    limitedUntil,
    dropWaitForSwitch,
    forgetWait,
    waitWithAccount,
    startRelease,
    credentialsChanged,
    tryLimitWait,
    scheduleAccount,
    queueHeld,
    queueHoldsFor,
    resumeWait,
    endWaitForUser,
    cancelLimitWait,
    turnHeld,
  } = limits;
  yield* limits.watchReadings;

  const giveUpRetrying = (rt: Runtime, turnId: TurnId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const stuck = yield* locked(
        rt,
        Effect.gen(function* () {
          const turn = rt.turn;
          const session = rt.session;
          if (!rt.retrying || turn?.id !== turnId || session === undefined) return undefined;
          yield* Effect.logWarning("thread gave up retrying").pipe(
            Effect.annotateLogs({
              threadId: rt.threadId,
              agent: rt.agent,
              afterMs: Duration.toMillis(config.retryDeadline ?? RETRY_DEADLINE),
            }),
          );
          rt.retrying = false;
          yield* notifyObservers(rt.threadId, "onRetrying", (observer) =>
            observer.onRetrying?.(rt.threadId, false),
          );
          yield* clearPendingRequests(rt, "retry-deadline");
          const wait = yield* limits.withBackup(rt, RETRIES_EXHAUSTED, "", undefined, turnId);
          if (wait !== undefined) yield* limits.enterWait(rt, wait);
          const failed =
            wait === undefined
              ? yield* recordFailure(rt, RETRIES_EXHAUSTED, "", turnId)
              : undefined;
          return { failed, wait, replyId: replyOf(rt, turnId), session, turn };
        }),
      );
      if (stuck === undefined) return;
      yield* stuck.session.interrupt.pipe(
        Effect.andThen(Deferred.await(stuck.turn.done)),
        Effect.timeoutOrElse({
          duration: config.interruptWatchdog,
          orElse: () =>
            Effect.fail(
              new InterruptHung({ timeoutMs: Duration.toMillis(config.interruptWatchdog) }),
            ),
        }),
        Effect.catchTag("InterruptHung", () => recoverOwned(rt, turnId)),
        Effect.ignore,
      );
      yield* locked(
        rt,
        Effect.gen(function* () {
          const { failed, wait } = stuck;
          if (wait !== undefined) {
            const last = yield* store.lastTurn(rt.threadId);
            if (last?.id === turnId && last.reason === "completed") {
              yield* dropWaitForSwitch(rt, wait.account);
              return yield* drainQueue(rt);
            }
            return yield* limits.scheduleWait(rt.threadId, wait);
          }
          if (failed === undefined) return;
          yield* publishFailure(rt, failed, turnId, stuck.replyId);
          const settled =
            rt.turn === undefined &&
            rt.session === stuck.session &&
            rt.status === "idle" &&
            (yield* store.lastTurn(rt.threadId))?.id === turnId;
          if (settled) {
            rt.errorAtRest = { session: stuck.session, turnId };
            yield* setStatus(rt, "error", failed.text);
          }
        }),
      );
    });

  const {
    persistQueue,
    syncQueue,
    sendNow,
    steerNow,
    deliverNext,
    switchHold,
    pumpDeliveries,
    sendInput,
    send,
    userTyped,
    withQueue,
    drainQueue,
    withSession,
    refuseMissingFolder,
    holdSteers,
    keepLooking,
  } = makeMessageQueue({
    store,
    hub,
    waits,
    checkouts,
    observers,
    notifyObservers,
    dispatch,
    getRuntime,
    publishMessage,
    withdrawMessage,
    setStatus,
    openTurn,
    markRunning,
    markSessionUsed,
    settleDelivery,
    finishTurn,
    startIdleTimer,
    failPendingDeliveries,
    failUnavailable,
    failUndelivered,
    waitWithAccount,
    endWaitForUser,
    queueHoldsFor,
    queueHeld,
    isShuttingDown: () => shuttingDown,
    openSession: (rt, thread, resumeAt, switchAttempt) =>
      openSession(rt, thread, resumeAt, switchAttempt),
    forkStopInMissing: (rt) => forkStopInMissing(rt),
    becomeIdle: (rt) => becomeIdle(rt),
    outlive,
    restoreGate,
    paired: (id) => workerHosts.paired(id),
    publishUpsert,
  });
  const unusedTurn = (rt: Runtime, turnId: TurnId | undefined) =>
    turnId === undefined
      ? Effect.sync(makeTurnId)
      : store
          .listTurns(rt.threadId)
          .pipe(
            Effect.map((turns) =>
              turns.some((turn) => turn.id === turnId) ? makeTurnId() : turnId,
            ),
          );

  type SendError = Exclude<Effect.Error<ReturnType<typeof sendNow>>, InputUndelivered>;
  const handover = makeDurableWork<
    InFlightSend,
    NonNullable<Runtime["inFlight"]> & { readonly sent?: Handover<SendError> },
    Handover<SendError>
  >({
    lockKey: (handed) => handed.rt.threadId,
    read: (handed) => Effect.sync(() => handed.rt.inFlight),
    owed: (item) => item.sent === undefined,
    actor: (item, { rt }) => Effect.succeed(fromStored(rt.actors.get(item.id))),
    perform: (item, _retry, { rt, published }) =>
      Effect.gen(function* () {
        if (rt.session === undefined) return undefined;
        if (!(yield* mayWriteIn(store, workerHosts.ownerOf, rt.threadId))) {
          yield* Effect.logWarning("a queued input not sent: its writer may not reach it").pipe(
            Effect.annotateLogs({ threadId: rt.threadId, itemId: item.id }),
          );
          if (published === true) yield* withdrawMessage(rt, item.id);
          rt.actors.delete(item.id);
          return { started: Exit.void, refused: true as const };
        }
        const started = yield* Effect.exit(
          sendNow(rt, rt.session, item.input, {
            turnId: item.turnId,
            messageId: item.id,
            ...(published === undefined ? {} : { published }),
          }).pipe(
            Effect.asVoid,
            Effect.catchTag("InputUndelivered", () => Effect.void),
          ),
        );
        return { started };
      }),
    markDone: (item, sent, { rt }) =>
      Effect.gen(function* () {
        rt.inFlight = undefined;
        yield* persistQueue(rt);
        return { ...item, sent };
      }),
  });

  const sendInFlight = (handed: InFlightSend) =>
    handover
      .attempt(handed, false)
      .pipe(
        Effect.flatMap((item) =>
          item?.sent === undefined
            ? Effect.die("no input was in flight")
            : Effect.succeed(item.sent),
        ),
      );

  const becomeIdle = makeIdleDelivery({
    store,
    setStatus,
    switchHold,
    pumpDeliveries,
    isShuttingDown: () => shuttingDown,
    unusedTurn,
    persistQueue,
    sendInFlight,
    finishTurn,
    setPendingRestart: (rt, reason) => setPendingRestart(rt, reason),
    reopenWhenIdle: (rt) => reopenWhenIdle(rt),
    queueHeld,
    waitWithAccount,
    startIdleTimer,
    startWorktreeWake: (rt, item) => startWorktreeWake(rt, item),
    syncQueue,
    deliverNext,
    restartIfPending: (rt) => restartIfPending(rt),
  });

  const { handleEvent, setBackground, setLapsedConnectors } = makeAgentEvents({
    kept,
    rememberAccount: accountScopes.remember,
    store,
    hub,
    decisions,
    hooked,
    serverRaised: (requestId) => serverApprovalOrigins.has(requestId),
    keptCards: () => keptCards,
    eventSink,
    forkDecision: outlive,
    config,
    hooks,
    checkouts,
    plans,
    hosts,
    notifyObservers,
    limitReadings,
    rateLimitShown,
    restartChecks,
    appendChunk,
    appendChunkLocked,
    appendDataPart,
    flushUnsaved,
    publishUpsert,
    setStatus,
    clearQuiet,
    scheduleActivity,
    startIdleTimer,
    openTurn,
    markRunning,
    settleDelivery,
    noteDeliveryStart,
    settleNote,
    recordFailure,
    keepError,
    finishTurn,
    publishFailure,
    turnHeld,
    modelChanged: limits.modelChanged,
    limitWaitOf: limits.limitWaitOf,
    withBackup: limits.withBackup,
    queueHeld,
    switchHold,
    turnWentThrough: limits.turnWentThrough,
    enterWait: limits.enterWait,
    scheduleWait: limits.scheduleWait,
    setRetrying,
    becomeIdle,
    forkStopInMissing: (rt) => forkStopInMissing(rt),
    restartIfPending: (rt) => restartIfPending(rt),
    reopenWhenIdle: (rt) => reopenWhenIdle(rt),
    reopenNow: (rt) => reopenNow(rt),
    beginBoundaryStop: (rt, session, turn) => beginBoundaryStop(rt, session, turn),
    setCurrentCheckout: (threadId, checkout) => setCurrentCheckout(threadId, checkout),
    noteOutward: makeNoteOutward(outwardTurns),
  });
  const { reloadHostConfig, setPendingRestart, restartIfPending, reopenWhenIdle, reopenNow } =
    makeSessionRestarts({
      store,
      hub,
      hosts,
      runtimes,
      dispatch,
      reopens,
      setStatus,
      stopSession,
      failUnavailable,
      openSession: (rt, thread, resumeAt, switchAttempt) =>
        openSession(rt, thread, resumeAt, switchAttempt),
    });

  const { clearPendingRequests, requestApproval, respond, noteAnswer } = makeServerApprovals({
    store,
    hub,
    decisions,
    hooked,
    eventSink,
    getRuntime,
    serverRequests,
    serverApprovalOrigins,
    setStatus,
    pumpDeliveries,
    drainQueue,
    withSession,
    becomeIdle,
    keptCards: () => keptCards,
  });
  const worktreeActivations =
    hookProc === undefined
      ? undefined
      : makeWorktreeActivations({
          local: worktreeHooksOn({
            proc: hookProc,
            loginPath: hookPath?.path ?? Effect.succeed(process.env["PATH"] ?? ""),
            stagingRoot: join(config.dataDir, "worktree-hooks"),
          }),
          ...(remoteHosts === undefined ? {} : { remote: remoteHosts }),
          dataDir: config.dataDir,
          store,
          publish: publishUpsert,
          ask: requestApproval,
        });
  const startWorktreeWake = makeWarmWorktreeWake({
    store,
    worktreeActivations,
    worktreeWakes,
    setStatus,
    becomeIdle,
  });
  const { resumeOptions } = makeResumePlans({
    store,
  });

  const { stopInMissing, forkStopInMissing, openSession, recoverOwned } = yield* makeSessions({
    kept,
    continuationBudget,
    accountScopeFor,
    limitReadings,
    store,
    hub,
    checkouts,
    hosts,
    sessions,
    worktreeActivations,
    folderStops,
    recoveries,
    activityTimers,
    seenConnectors,
    recordSeen,
    mcpEndpoint,
    sharedThroughProxyFor,
    withdrawMessage,
    appendChunkLocked,
    closeOpenMessages,
    closeLanes,
    flushUnsaved,
    storedReplies,
    appendDataPart,
    syncQueue,
    stopSession,
    recordFailure,
    finishTurn,
    publishFailure,
    setStatus,
    failUnavailable,
    publishUpsert,
    setRetrying,
    clearPendingRequests,
    holdCards: (threadId) => keptCards.hold(threadId),
    policyFor,
    ...admission,
    setPendingRestart,
    resumeOptions,
    handleEvent,
    setBackground,
    setLapsedConnectors,
    isShuttingDown: () => shuttingDown,
    markShutdownFailed: () => {
      shutdownFailed = true;
    },
    sharedFolder: (thread) => sessionFolder(sharedFolders, thread),
    bringNamed: (thread, { text, attachments = [] }, steer) =>
      Effect.gen(function* () {
        const attached = attachments.map(({ path }) => path);
        const wait = steer ? SHARED_NAMED_STEER_WAIT : undefined;
        const bringing = bringAttachments(objects, config.dataDir, thread.id, attached);
        yield* wait === undefined ? bringing : bringing.pipe(Effect.timeoutOption(wait));
        yield* sharedFolders?.bringNamed(thread, text, wait) ?? Effect.void;
      }),
    workerHosts,
    currentAppTools: () => appTools,
    outwardLogFor: outwardTurns.logFor,
  });
  const { claimClose, settleClose, guardHolds, restsNow, create } = makeThreadLifecycle({
    cancelWorktreeWake: (threadId) => FiberMap.remove(worktreeWakes, threadId),
    eventSink,
    store,
    hub,
    checkouts,
    hosts,
    remoteHosts,
    plans,
    mcpTokens,
    proxyTokens,
    runtimes,
    getRuntime,
    sessions,
    recoveries,
    closes,
    runningCloses,
    closeLock,
    setStatus,
    publishUpsert,
    cancelIdleTimer,
    stopSession,
    failPendingDeliveries,
    send,
    drainQueue,
    userTyped,
    dropSave: hooks.drop,
    openSession,
  });
  const claimStop = makeClaimStop({
    sessions,
    persistQueue,
    openTurn,
    finishTurn,
    setStatus,
    clearPendingRequests: (rt, reason) => clearPendingRequests(rt, reason),
  });

  const runStop = (rt: Runtime, target: StopClaim) =>
    Effect.gen(function* () {
      if ("background" in target) {
        yield* target.background.stopBackgroundTasks ?? Effect.void;
        return;
      }
      const settle = locked(
        rt,
        Effect.gen(function* () {
          rt.stopsPending = Math.max(0, (rt.stopsPending ?? 0) - 1);
          if (stopHeld(rt)) return;
          if (rt.turn === undefined && rt.session !== undefined && rt.status === "idle")
            yield* becomeIdle(rt);
          else if (rt.queue.length > 0 || rt.launch !== undefined) yield* drainQueue(rt);
          else yield* pumpDeliveries(rt);
        }),
      );
      if ("opening" in target) {
        const closing = yield* outlive(target.opening.pipe(Effect.ensuring(settle)));
        yield* Fiber.await(closing).pipe(Effect.timeoutOption(config.interruptWatchdog));
        return;
      }
      const turnId = target.turn.id;
      yield* Effect.gen(function* () {
        if (yield* Deferred.isDone(target.turn.done)) return;
        yield* target.session.interrupt.pipe(
          Effect.andThen(Deferred.await(target.turn.done)),
          Effect.timeoutOrElse({
            duration: config.interruptWatchdog,
            orElse: () =>
              Effect.fail(
                new InterruptHung({ timeoutMs: Duration.toMillis(config.interruptWatchdog) }),
              ),
          }),
          Effect.catchTag("InterruptHung", () => recoverOwned(rt, turnId)),
        );
      }).pipe(Effect.ensuring(settle));
    });

  const interrupt: ThreadRuntimesShape["interrupt"] = (threadId, options = {}) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const { turnId, by, endLimitWait } = options;
      const stop = Effect.gen(function* () {
        const target = yield* locked(rt, claimStop(rt, options));
        const stopsTurn = target !== undefined && "turn" in target;
        if (!stopsTurn && turnId === undefined) yield* keptCards.drop(threadId);
        if (stopsTurn && by?.kind === "user") yield* store.putWakeStop(threadId, target.turn.id);
        if (endLimitWait === true) yield* cancelLimitWait(threadId);
        if (target !== undefined) yield* runStop(rt, target);
      });
      yield* Effect.flatten(Fiber.join(yield* outlive(Effect.exit(stop))));
    });

  const beginBoundaryStop = (rt: Runtime, session: AgentSession, turn: Turn): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (rt.turn?.id !== turn.id || rt.session !== session) return;
      rt.stopAtBoundary = turn.id;
      if (session.closeToolGate !== undefined) return yield* session.closeToolGate;
      if (rt.capabilities?.steer !== true) return;
      const asked = yield* steerNow(rt, session, turn, gramSays(PAUSE_STOP_TEXT)).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't ask a paused agent to end its turn").pipe(
            Effect.annotateLogs({ threadId: rt.threadId, cause: Cause.pretty(cause) }),
            Effect.as(true),
          ),
        ),
      );
      if (!asked) {
        yield* Effect.logWarning("a paused agent refused the request to end its turn").pipe(
          Effect.annotateLogs({ threadId: rt.threadId }),
        );
      }
    });

  const stopAtToolBoundary: ThreadRuntimesShape["stopAtToolBoundary"] = (threadId) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      return yield* locked(
        rt,
        Effect.gen(function* () {
          const session = rt.session;
          const turn = rt.turn;
          if (session === undefined || turn === undefined) return false;
          yield* Effect.logInfo("thread stops at its next tool boundary").pipe(
            Effect.annotateLogs({ threadId, gated: session.closeToolGate !== undefined }),
          );
          yield* beginBoundaryStop(rt, session, turn);
          return true;
        }),
      );
    });

  const stopTask: ThreadRuntimesShape["stopTask"] = (threadId, taskId) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const session = yield* locked(
        rt,
        Effect.sync(() =>
          rt.background.some((task) => task.taskId === taskId) ? rt.session : undefined,
        ),
      );
      const notFound = new NotFound({ entity: "backgroundTask", id: taskId });
      if (session === undefined) return yield* Effect.fail(notFound);
      if (session.stopTask === undefined) {
        return yield* Effect.fail(
          new InvalidState({ message: "This agent can't stop a background task", threadId }),
        );
      }
      if (!(yield* session.stopTask(taskId))) return yield* Effect.fail(notFound);
    });

  const setCurrentCheckout: ThreadRuntimesShape["setCurrentCheckout"] = (threadId, checkout) =>
    Effect.gen(function* () {
      const thread = yield* store.updateThread(threadId, ({ currentCheckout, ...rest }) => {
        void currentCheckout;
        return checkout === undefined || samePath(checkout.path, rest.checkout.path)
          ? rest
          : { ...rest, currentCheckout: checkout };
      });
      yield* publishUpsert(thread);
      return thread;
    });

  let switchUnarchived: ((threadId: ThreadId) => Effect.Effect<void>) | undefined;

  const markAgentSession = (thread: Thread) =>
    Effect.gen(function* () {
      const agentSessionId = thread.agentSessionId;
      if (agentSessionId === undefined || thread.checkout.hostId !== undefined) return;
      const host = yield* hosts.get(thread.model.agent).pipe(Effect.option);
      const mark = Option.getOrUndefined(host)?.setSessionArchived;
      if (mark === undefined) return;
      yield* dispatch(
        thread.id,
        "agent session archive mark",
        mark({ cwd: thread.checkout.path, agentSessionId, archived: thread.parked }).pipe(
          Effect.catch((error) =>
            Effect.logDebug("agent session archive mark skipped").pipe(
              Effect.annotateLogs({ threadId: thread.id, message: error.message }),
            ),
          ),
        ),
      );
    });

  const afterEdit = <E>(threadId: ThreadId, f: ThreadEdit, write: ThreadEditWrite<E>) =>
    Effect.gen(function* () {
      const [before, edit] = yield* policyMethods.unparking(threadId, f);
      const thread = yield* write(edit);
      yield* publishUpsert(thread);
      const unarchived = before.parked && !thread.parked;
      if (thread.parked && !before.parked) outwardTurns.forget(threadId);
      if (before.parked !== thread.parked) yield* markAgentSession(thread);
      if (unarchived && switchUnarchived !== undefined) yield* switchUnarchived(threadId);
      const rt =
        runtimes.get(threadId) ??
        (unarchived && (yield* store.listQueue(threadId)).length > 0
          ? yield* getRuntime(threadId)
          : undefined);
      if (rt === undefined) return thread;
      if (unarchived) {
        yield* locked(rt, drainQueue(rt));
      } else if (thread.parked && !before.parked) {
        const atRest = yield* locked(
          rt,
          Effect.sync(
            () =>
              (rt.status === "idle" || rt.status === "error") &&
              !rt.activity.subagentsRunning &&
              rt.background.length === 0,
          ),
        );
        if (atRest) yield* stopSession(rt, "evict");
      } else if (thread.pinned !== before.pinned) {
        if (thread.pinned) {
          yield* cancelIdleTimer(rt);
        } else {
          yield* locked(
            rt,
            rt.status === "idle" && rt.session !== undefined ? startIdleTimer(rt) : Effect.void,
          );
        }
      }
      return thread;
    });
  const updateThread: ThreadRuntimesShape["updateThread"] = (threadId, f, ...forwarded) =>
    afterEdit(threadId, f, (edit) => store.updateThread(threadId, edit, ...forwarded));

  const summary = (thread: Thread, stored?: SnapshotItems) =>
    Effect.gen(function* () {
      const rt = runtimes.get(thread.id);
      const items = rt === undefined ? stored : undefined;
      const pendingRequests = items?.ledger.requests ?? (yield* store.listRequests(thread.id));
      const hostCapabilities =
        rt?.capabilities ??
        (yield* hosts.get(thread.model.agent).pipe(
          Effect.map((host) => host.capabilities),
          Effect.orElseSucceed(() => undefined),
        ));
      const live =
        rt === undefined
          ? {
              status: "cold" as const,
              queue: items?.queued === 0 ? [] : yield* store.listQueue(thread.id),
              capabilities: hostCapabilities,
              identity: undefined,
              usage: undefined,
              background: [],
              backgroundOutput: [],
              pendingRestart: undefined,
              lapsedConnectors: [],
              activity: undefined,
              compaction: undefined,
            }
          : yield* readWithoutWaitingOutTheLock(
              rt,
              Effect.sync(() => ({
                status: rt.status,
                queue: [...rt.queue],
                capabilities: rt.capabilities ?? hostCapabilities,
                identity: rt.identity,
                usage: rt.usage,
                background: rt.background,
                backgroundOutput: [...rt.backgroundOutput.values()],
                pendingRestart: rt.pendingRestart,
                lapsedConnectors: rt.lapsedConnectors,
                activity:
                  BUSY.has(rt.status) || rt.activity.subagentsRunning
                    ? rt.activity.line
                    : undefined,
                compaction: rt.compaction,
              })),
            );
      const activity = live.activity;
      const usage =
        items === undefined
          ? (live.usage ?? (yield* store.lastTurnUsage(thread.id)))
          : items.ledger.usage;
      const { plan, turnPlan } = items?.ledger.plan ?? (yield* plans.record(thread.id));
      const openWaits = items?.waits === 0 ? [] : yield* store.listWaits(thread.id);
      const helperResolved = items?.waits === 0 ? [] : yield* waits.helperResolved(thread.id);
      const result: ThreadSummary = {
        thread,
        status: live.status,
        pendingRequests,
        queue: live.queue,
        ...(activity === undefined ? {} : { activity }),
        ...(live.compaction === undefined ? {} : { compaction: live.compaction }),
        ...(live.capabilities === undefined ? {} : { capabilities: live.capabilities }),
        ...(live.identity === undefined ? {} : { identity: live.identity }),
        ...(usage === undefined ? {} : { usage }),
        ...(live.background.length === 0 ? {} : { background: live.background }),
        ...(live.backgroundOutput.length === 0 ? {} : { backgroundOutput: live.backgroundOutput }),
        ...(live.pendingRestart === undefined ? {} : { pendingRestart: live.pendingRestart }),
        ...(live.lapsedConnectors.length === 0 ? {} : { lapsedConnectors: live.lapsedConnectors }),
        ...(plan === undefined ? {} : { plan }),
        ...(turnPlan === undefined || turnPlan.length === 0 ? {} : { turnPlan }),
        ...(openWaits.length === 0 ? {} : { waits: openWaits }),
        ...(helperResolved.length === 0 ? {} : { helperResolved }),
      };
      return result;
    });

  const { switchSession, reopenSwitchTarget } = makeSessionSwitch({
    store,
    hosts,
    getRuntime,
    setStatus,
    stopSession,
    cancelIdleTimer,
    publishUpsert,
    isShuttingDown: () => shuttingDown,
    hasSessionFiber: (threadId) => FiberMap.hasUnsafe(sessions, threadId),
    drainQueue,
    modeAfterSwitch,
    openSession: (rt, thread, resumeAt, switchAttempt) =>
      openSession(rt, thread, resumeAt, switchAttempt),
  });
  const feedMethods = makeFeedMethods({
    store,
    runtimes,
    getRuntime,
    storedReplies,
    appendDataPart,
    publishMessage,
  });

  const limitMethods = makeLimitMethods({
    store,
    runtimes,
    getRuntime,
    limitTimers,
    resumeHolds,
    queueHolds,
    turnHolds,
    resumeWait,
    drainQueue,
  });

  const queueMethods = makeQueueMethods({
    store,
    runtimes,
    getRuntime,
    drainQueue,
    sendInput,
    userTyped,
    syncQueue,
    withSession,
    refuseMissingFolder,
    steerNow,
    withQueue,
    withdrawMessage,
    switchHold,
    pumpDeliveries,
    scheduleAccount,
    claimStop,
    runStop,
    paired: (id) => workerHosts.paired(id),
    publishUpsert,
  });

  const keptCards = makeKeptCards({
    store,
    hub,
    record: keptAnswers,
    cards: cardsKept,
    survivors: kept.survivors,
    getRuntime,
    noteAnswer,
    setMode: (rt, mode) =>
      Effect.gen(function* () {
        if (rt.session !== undefined) yield* rt.session.setMode(mode).pipe(Effect.ignore);
        yield* publishUpsert(
          yield* store.updateThread(rt.threadId, (thread) => ({ ...thread, mode })),
        );
      }),
    requestSystemDelivery: queueMethods.requestSystemDelivery,
    later: (threadId, work) => dispatch(threadId, "kept card answers", work),
  });
  yield* keptCards.withdrawOrphans;

  const closeMethods = makeCloseMethods({
    getRuntime,
    runningCloses,
    closeReleases,
    claimClose,
    settleClose,
    guardHolds,
    restsNow,
    pumpDeliveries,
  });

  const historyMethods = makePastMethods({
    objects,
    store,
    hub,
    hosts,
    setStatus,
    create,
    runtimes,
    config,
    getRuntime,
    stopSession,
    failUnavailable,
    publishUpsert,
    replaceFeed,
    openSession,
    notifyObservers,
    syncQueue,
    forgetWait,
    settled: hooks.settled,
  });

  const approvalMethods = makeApprovalMethods({
    respond,
  });

  const restartMethods = makeRestartMethods({
    finishWaitSwitch: limits.finishWaitSwitch,
    scheduleWait: limits.scheduleWait,
    store,
    hub,
    checkouts,
    hosts,
    runtimes,
    getRuntime,
    sessions,
    switchGenerations,
    switchConfigLock,
    reloadHostConfig,
    setPendingRestart,
    restartIfPending,
    reopenWhenIdle,
    reopenNow,
    setStatus,
    stopSession,
    failUnavailable,
    publishUpsert,
    openSession,
    interrupt,
  });

  const switchMethods = makeSwitchMethods({
    store,
    getRuntime,
    switchGenerations,
    switchConfigLock,
    publishUpsert,
    drainQueue,
    becomeIdle,
    modeAfterSwitch,
  });

  const holdsCards = (rt: Runtime) =>
    onlyWaits(rt) ? keptCards.hold(rt.threadId) : Effect.succeed(false);

  const sendWhatCameMeanwhile = (rt: Runtime) => Effect.andThen(drainQueue(rt), pumpDeliveries(rt));

  const restSession: ThreadRuntimesShape["restSession"] = (threadId, options) =>
    Effect.gen(function* () {
      const rt = runtimes.get(threadId);
      if (rt === undefined) return "none";
      const { lastError } = yield* store.getThread(threadId).pipe(Effect.orDie);
      const refused = restsOnModelUntil(lastError, yield* Clock.currentTimeMillis) !== undefined;
      const rested = yield* stopSession(
        rt,
        "evict",
        Effect.sync(() => {
          if (rt.agentRunning) return false;
          if (rt.queue.length === 0)
            return (evictable(rt) && rt.background.length === 0) || failedAtRest(rt);
          return refused && failedAtRest(rt) && !sentSince(rt, lastError!.at);
        }),
      );
      if (rested) return "rested";
      if (options?.keepingCards === true) {
        const restsWithCards = stopSession(
          rt,
          "awaitAnswer",
          Effect.suspend(() => holdsCards(rt)),
        ).pipe(Effect.tap((held) => (held ? locked(rt, sendWhatCameMeanwhile(rt)) : Effect.void)));
        if (yield* Fiber.join(yield* outlive(restsWithCards))) return "rested";
      }
      return yield* locked(
        rt,
        Effect.sync(() =>
          rt.session === undefined && rt.launch === undefined && NOTHING_RUNNING.has(rt.status)
            ? ("none" as const)
            : ("working" as const),
        ),
      );
    });

  const restSessionThen: ThreadRuntimesShape["restSessionThen"] = (threadId, then) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const rested = yield* stopSession(
        rt,
        "evict",
        Effect.sync(
          () =>
            !rt.agentRunning &&
            evictable(rt) &&
            rt.background.length === 0 &&
            rt.queue.length === 0,
        ),
      );
      return yield* locked(
        rt,
        Effect.gen(function* () {
          if (
            rt.session !== undefined ||
            rt.launch !== undefined ||
            rt.queue.length > 0 ||
            !NOTHING_RUNNING.has(rt.status)
          )
            return { state: "working" as const };
          const value = yield* then;
          return { state: rested ? ("rested" as const) : ("none" as const), value };
        }),
      );
    });

  const relocate = makeRelocate({
    store,
    sessions,
    getRuntime,
    stopSession,
    finishTurn,
    pumpDeliveries,
    drainQueue,
    publishUpsert,
  });

  const switchSettles = yield* FiberSet.make<void>();
  const agentSwitch = makeAgentSwitch({
    store,
    hosts,
    hub,
    getRuntime,
    switches: yield* FiberMap.make<ThreadId>(),
    refuseMissingFolder,
    runtimes: {
      ...switchMethods,
      switchSession,
      emitChunk: feedMethods.emitChunk,
      updateDataPart: feedMethods.updateDataPart,
      updateThread,
      requestSystemDelivery: queueMethods.requestSystemDelivery,
    },
    afterRelease: (rt) =>
      locked(
        rt,
        Effect.gen(function* () {
          if (rt.turn !== undefined) return;
          yield* becomeIdle(rt);
          yield* drainQueue(rt);
        }),
      ),
    limitedUntil: (thread) =>
      Effect.gen(function* () {
        return yield* limitedUntil(
          yield* quotaFor(thread),
          yield* Clock.currentTimeMillis,
          thread.model.model,
        );
      }),
    endLimitWait: (rt, previous) => locked(rt, dropWaitForSwitch(rt, accountOf(previous))),
    reopenTarget: reopenSwitchTarget,
    background: (effect) => FiberSet.run(switchSettles, effect).pipe(Effect.asVoid),
    gitState: (cwd) => git.local(cwd),
    roleHandoff: switchHandoff,
  });
  switchUnarchived = agentSwitch.giveOwed;
  observers.add({ onTurnEnd: agentSwitch.onTurnEnd });
  yield* Effect.forEach(
    (yield* store.listThreads).filter((thread) => thread.sessionSwitch !== undefined),
    agentSwitch.resumeAtBoot,
    { discard: true },
  );

  const takeUpKept = takeUpKeptSessions({
    kept,
    store,
    getRuntime,
    openTurn,
    finishTurn,
    failUnavailable,
    openSession,
  });
  let takenUp = false;

  const startFreshOn = makeStartFreshOn({
    store,
    hosts,
    getRuntime,
    drainQueue,
    freshSession: restartMethods.freshSession,
    emitChunk: feedMethods.emitChunk,
    factsOf: makeFactsOf({ store, gitState: (cwd) => git.local(cwd) }),
  });

  const sideChats = yield* makeSideChats({
    store,
    hub,
    hosts,
    admitted: admission.admitted,
    turnOf: (threadId) => runtimes.get(threadId)?.turn?.id,
  });

  const service = ThreadRuntimes.of({
    ...switchMethods,
    sideChats,
    restSession,
    restSessionThen,
    relocate,
    switchSession,
    switchAgent: agentSwitch.switchAgent,
    switchNotePlan: agentSwitch.switchNotePlan,
    handOverSwitch: agentSwitch.handOverSwitch,
    cutAtBoot,
    cutOutward: (threadId) => outwardTurns.cutTurn(threadId, cutAtBoot),
    settleCutAtBoot: Effect.sync(() => cutRecord.settle()),
    continuationBudget,
    ...queueMethods,
    holdSteers,
    sendQueuedAtBoot: agentSwitch.handOverOwed.pipe(
      Effect.andThen(queueMethods.sendQueuedAtBoot),
      Effect.andThen(keptCards.tellOwed),
    ),
    create,
    stopTask,
    send,
    interrupt,
    stopAtToolBoundary,
    queueHoldsFor,
    ...limitMethods,
    cancelLimitWait,
    credentialsChanged,
    tryLimitWait,
    stopInMissingFolder: (threadId) =>
      Effect.suspend(() => {
        const rt = runtimes.get(threadId);
        return rt === undefined ? Effect.void : stopInMissing(rt);
      }),
    setCurrentCheckout,
    respond,
    ...approvalMethods,
    requestApproval,
    session: (threadId) => withSession(threadId, (_rt, session) => Effect.succeed(session)),
    browserNotReadyOf: (threadId) =>
      Effect.gen(function* () {
        const rt = yield* getRuntime(threadId);
        const connectors = rt.session?.connectors;
        if (connectors === undefined || !rt.sessionBrowser) return undefined;
        const thread = yield* store.getThread(threadId);
        return yield* connectorsAsked(connectors, browserServersOf(thread.model.agent)).pipe(
          Effect.map((servers) => browserNotReady(thread.model.agent, servers)),
          Effect.timeoutOption(BROWSER_READY_TIMEOUT),
          Effect.map(Option.getOrUndefined),
          Effect.catchTag("AgentUnavailable", () => Effect.succeed(undefined)),
        );
      }),
    moveCheckout: (threadId, checkout) =>
      Effect.gen(function* () {
        const rt = yield* getRuntime(threadId);
        return yield* locked(
          rt,
          Effect.gen(function* () {
            rt.modelHostId = undefined;
            const thread = yield* store.updateThread(threadId, ({ currentCheckout: _c, ...t }) => ({
              ...t,
              checkout,
            }));
            yield* publishUpsert(thread);
            yield* reopenWhenIdle(rt);
            return thread;
          }),
        );
      }),
    addDirectories: (threadId, paths) =>
      Effect.gen(function* () {
        const rt = yield* getRuntime(threadId);
        return yield* locked(
          rt,
          Effect.gen(function* () {
            const thread = yield* store.updateThread(threadId, (t) => {
              const granted = [...(t.additionalDirectories ?? [])];
              for (const path of paths) {
                if (!granted.some((existing) => samePath(existing, path))) granted.push(path);
              }
              return { ...t, additionalDirectories: granted };
            });
            yield* publishUpsert(thread);
            const live = rt.session?.addDirectories;
            const applied =
              live === undefined ? false : yield* live(thread.additionalDirectories ?? []);
            if (!applied) yield* reopenWhenIdle(rt);
            return thread;
          }),
        );
      }),
    ...restartMethods,
    startFreshOn: (threadId, model) => startFreshOn(threadId, model),
    setMode: (threadId, mode) =>
      Effect.gen(function* () {
        const generation = switchGenerations.get(threadId);
        const rt = yield* getRuntime(threadId);
        yield* locked(
          rt,
          Effect.gen(function* () {
            if (
              switchGenerations.get(threadId) !== generation ||
              (yield* store.getThread(threadId)).sessionSwitch !== undefined
            )
              return yield* new InvalidState({
                threadId,
                message:
                  "The orchestrator changed while this mode selection waited. Review the current session and select again.",
              });
            if (rt.session !== undefined) {
              yield* rt.session.setMode(mode).pipe(
                Effect.mapError(
                  (refused) =>
                    new InvalidState({
                      message: `The agent didn't switch mode: ${refused.message}`,
                      threadId,
                    }),
                ),
              );
            }
            const thread = yield* store.updateThread(threadId, (t) => ({ ...t, mode }));
            yield* publishUpsert(thread);
          }),
        );
      }),
    setModel: (threadId, model) =>
      Effect.gen(function* () {
        const generation = switchGenerations.get(threadId);
        const before = yield* store.getThread(threadId);
        if (before.sessionSwitch !== undefined)
          return yield* new InvalidState({
            threadId,
            message: "Wait for the orchestrator switch before changing its model.",
          });
        const otherAgent = otherAgentRefusal(threadId, before.model, model);
        if (otherAgent !== undefined) return yield* otherAgent;
        const rt = yield* getRuntime(threadId);
        model = yield* resolveThreadModelSwitch(
          hosts,
          remoteHosts,
          store,
          before,
          model,
          rt.modelHostId,
        );
        if (!profileAllowsModel(before.profile, model.model)) {
          const listed = yield* selectableModels(store, hosts, model.agent, model.profileId).pipe(
            Effect.orElseSucceed(() => undefined),
          );
          const row = listedRow(listed, model.model);
          yield* checkProfileModel(before, model.model, row ?? { id: model.model }).pipe(
            Effect.mapError((e) => new InvalidState({ threadId, message: e.message })),
          );
        }
        yield* checkFastSelection(hosts, model);
        yield* locked(
          rt,
          Effect.gen(function* () {
            const current = yield* store.getThread(threadId);
            if (
              switchGenerations.get(threadId) !== generation ||
              current.sessionSwitch !== undefined
            )
              return yield* new InvalidState({
                threadId,
                message:
                  "The orchestrator changed while this model selection waited. Review the current session and select again.",
              });
            const movedAgent = otherAgentRefusal(threadId, current.model, model);
            if (movedAgent !== undefined) return yield* movedAgent;
            const session = rt.session;
            yield* confirmSelection(session, threadId, model);
            if (model.model !== current.model.model) yield* limits.dropBackup(rt);
            const thread = yield* store.updateThread(threadId, (t) => ({
              ...withoutModelError(t),
              model,
              speedState: { speed: "unknown", detail: "Awaiting the CLI speed report." },
            }));
            yield* publishUpsert(thread);
            if (session?.needsReopenFor?.(model.model) === true) yield* reopenWhenIdle(rt);
            else if (session && !session.confirmedModel) yield* session.setModel(model);
            yield* limits.modelChanged(rt, thread);
          }),
        );
      }),
    updateThread,
    updateThreadDeciding: (id, f, ...rest) =>
      afterEdit(id, f, (edit) => store.updateThreadDeciding(id, edit, ...rest)),
    ...closeMethods,
    markCompleted: (threadId, reason) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const thread = yield* store.setCompletion(
          threadId,
          reason === undefined ? undefined : { at: now, reason },
        );
        yield* publishUpsert(thread);
        return thread;
      }),
    updateCompletion: (threadId, f) =>
      store
        .updateCompletion(threadId, f)
        .pipe(Effect.tap(({ thread, changed }) => (changed ? publishUpsert(thread) : Effect.void))),
    ...feedMethods,
    status: (threadId) =>
      getRuntime(threadId).pipe(
        Effect.flatMap((rt) =>
          locked(
            rt,
            Effect.sync(() => rt.status),
          ),
        ),
      ),
    quiet: (threadId) =>
      getRuntime(threadId).pipe(
        Effect.flatMap((rt) =>
          locked(
            rt,
            Effect.sync(() => rt.quiet),
          ),
        ),
      ),
    compacting: (threadId) =>
      getRuntime(threadId).pipe(
        Effect.flatMap((rt) =>
          locked(
            rt,
            Effect.sync(() => rt.compaction !== undefined),
          ),
        ),
      ),
    activity: (threadId) =>
      getRuntime(threadId).pipe(
        Effect.flatMap((rt) =>
          locked(
            rt,
            Effect.sync(() =>
              BUSY.has(rt.status) || rt.activity.subagentsRunning ? rt.activity.line : undefined,
            ),
          ),
        ),
      ),
    ...threadSnapshots(store, runtimes, summary),
    unreadInput: unreadInputOf(store, runtimes),
    ...makeWorkingThreads(runtimes, sideChats),
    shutdown: Effect.suspend(() => {
      shuttingDown = true;
      if (kept.on) detachKept();
      return Effect.andThen(sideChats.shutdown, FiberMap.clear(sessions)).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            shutdownFailed ? Effect.die("Agent session teardown failed") : Effect.void,
          ),
        ),
      );
    }),
    stopAccepting: Effect.sync(() => {
      shuttingDown = true;
    }),
    openSessions: FiberMap.size(sessions),
    processIds: Effect.gen(function* () {
      const pids: Array<readonly [ThreadId, number]> = [];
      for (const rt of runtimes.values()) {
        const pid = rt.session?.processId === undefined ? undefined : yield* rt.session.processId;
        if (pid !== undefined) pids.push([rt.threadId, pid]);
      }
      return pids;
    }),
    ...historyMethods,
    setAppTools: (port) =>
      Effect.suspend(() => {
        appTools = port;
        if (takenUp) return Effect.void;
        takenUp = true;
        return takeUpKept;
      }),
    ...policyMethods,
    observe: (observer) =>
      Effect.acquireRelease(
        Effect.sync(() => void observers.add(observer)),
        () => Effect.sync(() => void observers.delete(observer)),
      ),
  });
  yield* waits.bindTranscript(service);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (!kept.on) return;
      shuttingDown = true;
      detachKept();
    }),
  );
  return ThreadRuntimes.of(ownedRuntimes(service, store, workerHosts.ownerOf));
});
