import type { SplitReply } from "./reply-splits.ts";
import type { StoredReply } from "./restored-cards.ts";
import type { StoredActor } from "../host/ownership.ts";
import {
  type EndedEvent,
  type AgentUnavailable,
  type MessageId,
  type ModelRef,
  TurnId,
  type UsageSummary,
  type WorkspaceId,
  ThreadId,
  type ThreadStatus,
  type LimitWait,
  type AgentCapabilities,
  type ThreadIdentity,
  type QueuedInput,
  QueueItemId,
  type SessionRestartReason,
  type WaitItem,
  type AgentKind,
  type BackgroundTask,
  type BackgroundOutput,
  type WorkerQuiet,
  type CompactionActivity,
  type AgentStatus,
  type GramUIMessageChunk,
  type ToolTime,
  NotFound,
  type GramUIMessage,
  type ServerEvent,
  type ThreadNotFound,
  type HostId,
  type UserInput,
} from "@gram/contracts";
import type { MessageAccumulator } from "./message-accumulator.ts";
import type { ThreadFeedItem } from "../events/event-hub.ts";
import type * as Deferred from "effect/Deferred";
import type * as Semaphore from "effect/Semaphore";
import type { AgentSession } from "@gram/agents";
import type { CostLedger } from "./cost-ledger.ts";
import type { SystemDelivery } from "./system-delivery.ts";
import type { ActivityTracker } from "./activity.ts";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Cause from "effect/Cause";
import type { CloseThreadOptions } from "./thread-runtimes-shape.ts";

export interface InFlight {
  readonly messageId: MessageId;
  /** A split reply still receives its tool results under the agent's original message id. */
  splitFrom?: MessageId;
  /** The session host at the time this lane started. */
  readonly commandHost?: HostId | undefined;
  /** The turn the message started in; a background subagent's transcript is saved after it ends. */
  readonly turnId: TurnId | undefined;
  readonly accumulator: MessageAccumulator;
  /** Native source events admitted once per live tool call, even when capture is refused. */
  readonly imageSources: Set<string>;
  /** Genuine native reads admitted in this lane/turn only; never persisted. */
  readonly imageReads: Map<string, string>;
  readonly items: Array<ThreadFeedItem>;
  /** Preliminary tool snapshots can retain this message after its reply finishes. */
  retainedToolOutput: boolean;
  /** The `Task`/`Agent` call this lane belongs to, on a subagent transcript. */
  readonly parentToolUseId: string | undefined;
  /** A subagent transcript, which outlives the turn while the subagent runs in the background. */
  nested: boolean;
  /** Saw `finish` or `abort`: clients treat any later chunk as the message streaming again. */
  finished: boolean;
  /**
   * What is stored of it is whole, as `message.settled` last said: until then the stored copy is
   * part of it, and the event sink's backfill leaves it to be sent when it settles.
   */
  settled: boolean;
  /** The store holds it open, so a save adds what is new to it (`appendToMessage`). */
  keptOpen: boolean;
  /** The feed revision it was last stored whole at. */
  rev: number;
  /** A completed part is held here and not yet stored, which a save within `SAVE_WITHIN` stores. */
  unsaved: boolean;
  /** The stored message it goes on with, which the agent says again from its start. */
  stored?: StoredReply | undefined;
  /** What was stored stands for what the agent didn't say again: clients get it whole once closed. */
  stands?: boolean;
}

/**
 * How long a completed part waits for more to be stored with it. What a crash loses of a turn that
 * ends with it; a turn that goes on in its agent says all of it again.
 */
export const SAVE_WITHIN = "1 second";

/** The turn's reply that is still streaming: the latest open top-level message. */
export const openReply = (rt: Runtime) =>
  [...rt.open.values()].findLast((inFlight) => !inFlight.nested && !inFlight.finished);

/** The still-streaming transcript of the subagent `toolCallId` spawned. */
export const openLane = (rt: Runtime, toolCallId: string) =>
  [...rt.open.values()].findLast(
    (inFlight) => inFlight.parentToolUseId === toolCallId && !inFlight.finished,
  );

/** Whether a claimed stop is still under way, which holds what would start the next turn. */
export const stopHeld = (rt: Runtime): boolean => (rt.stopsPending ?? 0) > 0;

/**
 * A stop claimed under the runtime's lock, for the launch, the open turn or, between turns,
 * the background agents. `runStop` carries it out once the lock is let go.
 */
export type StopClaim =
  | { readonly opening: Effect.Effect<void>; readonly turn: Turn }
  | { readonly background: AgentSession }
  | { readonly session: AgentSession; readonly turn: Turn };

export interface Turn {
  readonly id: TurnId;
  /** Epoch ms it opened: only a turn opened after an account's limit says it lifted. */
  readonly startedAt: number;
  readonly done: Deferred.Deferred<void>;
  usage: UsageSummary | undefined;
  producedOutput?: boolean;
  /** The latest top-level message it opened, which carries how the turn ended. */
  reply?: MessageId;
  /** Stopped before dispatch. The input itself carries the end, and there is no checkout to snapshot. */
  stoppedLaunch?: MessageId;
  /** Its replies this Gram saw finish and let go of: none goes on again (`feed-writer.ts`). */
  closed?: Set<MessageId>;
  /** The messages whose chunks it refused, so the rest of each is dropped unread (`feed-writer.ts`). */
  refused?: Set<MessageId>;
  /** A Gram before this one opened it, and the agent says it again from its start. */
  readonly takenUp?: boolean;
  model: ModelRef;
  /**
   * Epoch ms the latest input of the turn's main conversation reached the agent: its start, a steer
   * it took or a tool result. The next request starts after it, so it bounds that request's start
   * from below; saved as `UsageSummary.lastRequestAt`.
   */
  lastInputAt: number;
  /** Gram opened it to compact the idle thread (`IdleCompactNotice`); see `idleCompaction`. */
  idleCompaction?: { compacted: boolean; readonly workspaceId: WorkspaceId | undefined };
  /** The agent may have taken a system delivery steered into it, so it gets no other. */
  unconfirmedDelivery?: true;
  /** A delivery was steered into it, taken or not: what waits isn't tried in it by itself again. */
  triedDelivery?: true;
  /** Messages steered straight into it that stayed queued: a later one waits behind them. */
  queuedSteers?: Set<QueueItemId>;
}

/** The key a system delivery was steered under; `superseded` once replaced or cancelled there. */
export interface SteeredKey {
  readonly key: string;
  /** The keys that waited ahead of it, where it goes back behind them (`waitAgain`). */
  readonly ahead: ReadonlySet<string>;
  superseded: boolean;
}

export interface Runtime {
  readonly threadId: ThreadId;
  readonly lock: Semaphore.Semaphore;
  /** Set while a steer waits on its agent with `lock` let go (`steerLanded`). */
  steering?: Deferred.Deferred<void> | undefined;
  /**
   * The queued items `putFirst` put ahead of a steer the agent might refuse, by id, so an edit
   * keeps them there (`takeQueued`).
   */
  queuedFirst?: Set<QueueItemId> | undefined;
  /**
   * How many events the event loop has handled of the session counting them with `emitted` (its
   * `eventsEmitted`, which a wrapped session shares), as `noteEventsHandled` records.
   */
  eventsHandled?: { readonly emitted: () => number; readonly count: number } | undefined;
  /** Woken when the event loop handles an event or its session ends. */
  eventsWake?: Deferred.Deferred<void> | undefined;
  /** Confirms the event being handled to its session, so that no later Gram replays it (`handling`). */
  confirmEvent?: (() => void) | undefined;
  /**
   * Held while the stored transcript, `open` and `seq` change, and while a replay reads them. Only
   * ever taken inside `lock` or on its own, so a replay needn't wait on `lock`, which a turn holds
   * across its git checkpoints and a session open.
   */
  readonly feedLock: Semaphore.Semaphore;
  status: ThreadStatus;
  /**
   * A deadline's stop left this session's turn failed (`giveUpRetrying`): the agent's `idle` after
   * that turn is its tail and keeps the error, whichever of the two the lock lets in first.
   */
  errorAtRest?: { readonly session: AgentSession; readonly turnId: TurnId } | undefined;
  session: AgentSession | undefined;
  /**
   * The last session that ended by itself, its events run out, rather than by a stop: a reopen
   * that asked to stop it after that finds the thread cold and leaves it so.
   */
  endedOnItsOwn?: AgentSession | undefined;
  /** Whether `session` was opened with the user's browser (`OpenSessionOptions.browser`). */
  sessionBrowser: boolean;
  /**
   * The session’s original login and profile, with the current model’s subscription pool.
   */
  quota: string | undefined;
  servingModel?: string | undefined;
  /** Machine/login scope captured when this process opened; never reassigned from another CLI. */
  accountScope?: string | undefined;
  /** That profile, a gateway's, whose limits aren't the subscription's; absent on the CLI's own login. */
  profileId: string | undefined;
  /**
   * `Thread.limitWait` as the store has it: while set, nothing but the user's own input starts a
   * turn, and the queue and system deliveries wait for the resume.
   */
  limitWait: LimitWait | undefined;
  /** The wait the thread last resumed from, until a turn completes: a backoff counts on from it. */
  resumedFrom: LimitWait | undefined;
  /**
   * The reset a resume went ahead of (the user's, an orchestrator's, or one on evidence the limit
   * no longer applies), until a turn completes: refused again, the thread holds to it, or to the
   * later one the refusal names, and the wait says the try was refused.
   */
  earlyFrom?: number | undefined;
  /**
   * The user resumed the wait now: the turn that carries the resume starts even while the account
   * is still known to be limited (`waitWithAccount`), once. Dropped as any turn opens.
   */
  admitted: boolean;
  capabilities: AgentCapabilities | undefined;
  identity: ThreadIdentity | undefined;
  /** The latest usage report: the context meter and cost ticker. */
  usage: UsageSummary | undefined;
  /** Turns the sessions' own cost counters into the thread's, which `usage.costUsd` shows. */
  readonly cost: CostLedger;
  /** The checkout the session runs in; set when the session opens. */
  cwd: string | undefined;
  /** Machine the caller placed this thread on, when `checkout.hostId` is absent. */
  modelHostId?: HostId | undefined;
  queue: Array<QueuedInput>;
  /**
   * A send that opened the session, which goes as its first turn. Its message is in the feed from
   * the send on, under the item's id, so clients never see it in `queue`. The store keeps it at the
   * queue's head, so a restart sends it as a queued item; a message never shares an id with a
   * queued item, so the boot and a failed open take the message back.
   */
  launch: (QueuedInput & { readonly turnId: TurnId }) | undefined;
  /**
   * The input on its way to the agent, a launch or the queue's head: gone from `queue`, but kept
   * at the stored queue's head with its turn until the agent has taken it, so a crash in between
   * sends it again rather than lose it. Its message, if published, has the item's id.
   */
  inFlight: (QueuedInput & { readonly turnId: TurnId }) | undefined;
  /** When each queued item was queued and how many messages it holds, since the server started. */
  readonly queuedAt: Map<
    QueueItemId,
    { readonly at: number | undefined; readonly messages: number }
  >;
  /** The key of each queued notice `sendNotice` may replace, since the server started. */
  readonly noticeKeys: Map<QueueItemId, string>;
  /**
   * Who each input was written for, by its id (`recordActor`): kept with it in the store, and
   * every attempt to send it, after a restart too, runs as them (`host/ownership.ts`).
   */
  readonly actors: Map<QueueItemId, StoredActor>;
  turn: Turn | undefined;
  /** Messages still streaming (or finished this turn), by id; subagent transcripts can interleave. */
  readonly open: Map<MessageId, InFlight>;
  commandHost?: HostId | undefined;
  commandEnds?: Map<HostId, number> | undefined;
  /** Running tool calls whose command GitHub will react to (`touchesRemote`), by tool call id. */
  readonly remoteCalls: Set<string>;
  /** The turn `stopAtToolBoundary` stops once no tool call is in flight. */
  stopAtBoundary: TurnId | undefined;
  /** One of those ran in the turn now open. */
  touchedRemote: boolean;
  seq: number;
  /**
   * Why we're closing the session, so its exit maps to the right status. `awaitAnswer`: its turn
   * waits on cards that outlive it (`KeptCards.hold`), so the thread rests until they're answered.
   */
  stopping:
    | "interrupt"
    | "evict"
    | "awaitAnswer"
    | "close"
    | "recover"
    | "rewind"
    | "folderGone"
    | undefined;
  /** `close` has begun, so a watchdog recovery must neither start nor reopen the session. */
  closing: boolean;
  /** `whileAtRest` is working on its checkout, so sends are turned away until it ends. */
  reserved: boolean;
  endedReason: string | undefined;
  /** The adapter saw its own CLI killed by SIGKILL. */
  agentKilled: boolean;
  /** The session's agent exited cleanly between turns (`EndedEvent.clean`). */
  agentEndedClean?: boolean;
  /** The joined machine the session's `ended` said restarted under it (`EndedEvent.restartedMachine`). */
  restartedMachine: string | undefined;
  /** With `restartedMachine`: the machine was replaced rather than restarted (`EndedEvent.moved`). */
  machineMoved?: true | undefined;
  /** The joined machine the session's `ended` said was lost under it (`EndedEvent.lostMachine`). */
  lostMachine: string | undefined;
  /**
   * The joined machine whose restart the next session to open resumes after, so it puts that in the
   * transcript; and whether a cut turn is continued or only the queue goes on.
   */
  machineRestart:
    | {
        readonly machine: string;
        readonly continued: "turn" | "queue";
        readonly moved?: true;
      }
    | undefined;
  /** The turn the user asked to stop, which a machine restart under it never continues. */
  stopAsked: TurnId | undefined;
  /**
   * How many claimed stops are still under way (`claimStop`, `runStop`): until every one has
   * settled nothing queued or delivered starts a turn, so a session's interrupt, which can arrive
   * late, never reaches the next turn instead of the one it was claimed for.
   */
  stopsPending?: number | undefined;
  /** The checkout or granted folders changed mid-turn; reopen the session once it's idle. */
  reopenOnIdle: boolean;
  /**
   * A restart was asked for (`asked`) or made on its own (its reason), so the next session to open
   * puts the `session-restart` marker in the transcript. Called off by any end of a session but the
   * one stopped to reopen.
   */
  restartMarker: "asked" | SessionRestartReason | undefined;
  /**
   * The thread's recent turns, as the agent reads them ahead of the next input it is sent, because
   * the session that opened could not resume the agent's own conversation and opened without it
   * (`lostSessionContext`). Cleared once an input carrying it reaches the agent.
   */
  lostSession: string | undefined;
  /** `mcpConfigChanged` reached the session, which restarts at its next point of rest. */
  pendingRestart: SessionRestartReason | undefined;
  /** When the last background task ended, while a pending restart waits `BACKGROUND_SETTLE`. */
  tasksEndedAt: number | undefined;
  /**
   * The agent said it is running with no turn open, until it says it is idle: Claude's turn to
   * report on a background task, whose turn opens only once its reply starts.
   */
  agentRunning: boolean;
  /**
   * A reopen has begun and the next session isn't in yet: the outgoing session's last events
   * mustn't make the thread idle, or the queue would drain into the session being replaced.
   */
  reopening: boolean;
  activeWorktreeHook?: boolean | undefined;
  resumedWorktreeNotice?: QueueItemId | undefined;
  worktreeHookNote?: string | undefined;
  /** Who stopped the last turn (`stopNote`), told to the agent with the next input it is sent. */
  stopNote?: string | undefined;
  switchSource?: AgentSession | undefined;
  /**
   * Set while a switch's old session stops, outside the lock: what it did meanwhile (asked a
   * question or approval, started a turn, a subagent or background work) that the switch must not
   * carry past, by `arrived`, as the agent events read it after each event.
   */
  switchFence?: { readonly id: string; arrived?: string | undefined } | undefined;
  switchOpening?:
    | { id: string; ack: Deferred.Deferred<AgentSession, AgentUnavailable> }
    | undefined;

  /** System deliveries waiting for the thread to be free, by key, oldest first. Never in `queue`. */
  readonly deliveries: Map<string, SystemDelivery>;
  /**
   * The key of the delivery out on a steer the agent hasn't answered, in neither `deliveries` nor
   * `carrying`; `superseded` once that request was replaced or cancelled (`supersedeSteered`).
   */
  steeredDelivery?: SteeredKey | undefined;
  /** A look at the deliveries that wait is on its way (`makeKeepLooking`). */
  lookingAtDeliveries?: boolean;
  /**
   * The delivery the open turn carries, until the adapter shows it has it or the turn is lost. One
   * `steered` into the turn (under its key) settles only as the turn ends, since what streams after
   * the steer may be the agent's work from before it; a turn the adapter ends in error puts it
   * back to wait under its key, as it would have waited behind the turn unsteered, unless that
   * request was replaced or cancelled.
   */
  carrying:
    | {
        readonly turnId: TurnId;
        readonly delivery: SystemDelivery;
        readonly steered?: SteeredKey;
        /** The agent natively began the turn (`SystemDelivery.started`), told once. */
        readonly started?: true;
      }
    | undefined;
  /**
   * The Waiting on you items a note in turn `turnId` told of, recorded as heard once the agent
   * takes that turn's input as a delivery is (`settleDelivery`), and dropped as news otherwise.
   */
  noteHeard:
    | {
        readonly turnId: TurnId;
        readonly items: ReadonlyArray<WaitItem>;
        /** Of `items`, those whose wake the note ended (`ThreadWaits.carried`). */
        readonly woke: ReadonlyArray<WaitItem>;
      }
    | undefined;
  /**
   * The agent reported `retrying` in the open turn and has shown no progress since, which `status`
   * shows as `running`.
   */
  retrying: boolean;
  /** The agent the session opened with; set when the session opens. */
  agent: AgentKind | undefined;
  /** The live activity line, derived from agent events. */
  readonly activity: ActivityTracker;
  /** The session's background tasks still running, from its latest `backgroundTasks` event. */
  background: ReadonlyArray<BackgroundTask>;
  /**
   * The latest output tail of each of `background`'s shells that has written any, by task id; a
   * task's goes when it leaves `background`.
   */
  readonly backgroundOutput: Map<string, BackgroundOutput>;
  /** The live session's claude.ai connectors that need signing in again (`connectorsLapsed`). */
  lapsedConnectors: ReadonlyArray<string>;
  lastProgressAt: number;
  lastTool: string | undefined;
  readonly runningTools: Set<string>;
  /** Each open message's tool calls' times so far (`MessageMetadata.toolTimes`), by message. */
  readonly toolTimes: Map<MessageId, Record<string, ToolTime>>;
  /**
   * A message steered in while the turn's reply streamed: the reply it went in after, which closes
   * at its next new part so what follows draws below the message (`splitAfterSteer`).
   */
  steerSplit: { readonly turnId: TurnId; readonly reply: MessageId } | undefined;
  /**
   * Input steered into a turn since its last tool result, with that turn: the agent took it, but
   * reads it only once the tool calls under way return (`unreadInput`). A tool result empties it;
   * one steered into a turn no longer open doesn't count.
   */
  unreadSteers?: Array<{ readonly turnId: TurnId; readonly input: UserInput }> | undefined;
  /** The open turn's replies by the agent's own ids, as steers split them (`reply-splits.ts`). */
  readonly splitReplies: Map<MessageId, SplitReply>;
  /**
   * The agent is saying again what a Gram before this one stored: until it is through, the stored
   * replies are the fuller copies, and nothing of theirs is saved over (`restored-cards.ts`).
   */
  sayingAgain?: boolean;
  quiet: WorkerQuiet | undefined;
  /** The compaction the agent reports under way, which `thread.status` carries while it lasts. */
  compaction: CompactionActivity | undefined;
  /** The line clients last received, and when. */
  activityPublished: string | undefined;
  activityPublishedAt: number;
}

/**
 * The most changed messages a resume sends; further behind, the full history is as cheap and
 * starts the client over.
 */
export const RESUME_MAX_MESSAGES = 256;

/** How much of an `AgentUnavailable` message the log line carries. */
export const UNAVAILABLE_LOG_CHARS = 500;

/** Statuses that show an activity line. */
export const BUSY: ReadonlySet<ThreadStatus> = new Set([
  "starting",
  "running",
  "needsApproval",
  "needsInput",
]);

/** What an agent says while it works on its turn. */
export const WORK_STATUSES: ReadonlySet<AgentStatus> = new Set<AgentStatus>([
  "running",
  "compacting",
]);

export const ACTIVITY_THROTTLE_MS = 250;

export const agentStatus = (status: AgentStatus): ThreadStatus => {
  switch (status) {
    case "starting":
      return "starting";
    case "idle":
      return "idle";
    case "running":
    case "compacting":
    case "retrying":
      return "running";
    case "awaitingApproval":
      return "needsApproval";
    case "awaitingInput":
      return "needsInput";
    case "error":
      return "error";
  }
};

export const sameCompaction = (
  a: CompactionActivity | undefined,
  b: CompactionActivity | undefined,
): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.startedAt === b.startedAt &&
    a.trigger === b.trigger &&
    a.preTokens === b.preTokens);

/** A chunk of the agent's own output (text, reasoning, a tool call or its result), not framing. */
export const showsProgress = (chunk: GramUIMessageChunk) =>
  chunk.type.startsWith("text-") ||
  chunk.type.startsWith("reasoning-") ||
  chunk.type.startsWith("tool-");

export const makeTurnId = () => Schema.decodeSync(TurnId)(randomUUID());

export const makeThreadId = () => Schema.decodeSync(ThreadId)(randomUUID());

export const makeQueueItemId = () => Schema.decodeSync(QueueItemId)(randomUUID());

/**
 * Runs `effect` holding the thread's lock. Effect's `Semaphore` is first in, first out, so a
 * section another fiber queued can land between two of the event loop's: the sections must not
 * count on running back to back (see `errorAtRest`, `endedOnItsOwn`).
 */
export const locked = <A, E, R>(rt: Runtime, effect: Effect.Effect<A, E, R>) =>
  rt.lock.withPermits(1)(effect);

/**
 * Idle with a session and no background subagent, which stopping the session would kill; the last
 * one to finish arms the idle timer again. Holds the lock.
 */
/** Statuses in which a queued item has nothing to wait for. */
export const NOTHING_RUNNING: ReadonlySet<ThreadStatus> = new Set(["idle", "error", "cold"]);

export const evictable = (rt: Runtime) =>
  rt.status === "idle" && rt.session !== undefined && !rt.activity.subagentsRunning;

/**
 * Whether a session kept open after its last turn failed has nothing more to do: no turn, nothing
 * running under it and nothing due to be delivered. Its queue is the caller's to weigh.
 */
export const failedAtRest = (rt: Runtime): boolean =>
  rt.status === "error" &&
  rt.session !== undefined &&
  rt.turn === undefined &&
  rt.launch === undefined &&
  rt.deliveries.size === 0 &&
  rt.background.length === 0 &&
  !rt.activity.subagentsRunning;

/** Whether the open turn waits on the user and nothing else runs or waits to go. Holds the lock. */
export const onlyWaits = (rt: Runtime): boolean =>
  rt.turn !== undefined &&
  (rt.status === "needsApproval" || rt.status === "needsInput") &&
  rt.session !== undefined &&
  !rt.closing &&
  rt.inFlight === undefined &&
  rt.stopAsked !== rt.turn.id &&
  rt.stopAtBoundary !== rt.turn.id &&
  rt.queue.length === 0 &&
  rt.deliveries.size === 0 &&
  rt.background.length === 0 &&
  !rt.activity.subagentsRunning;

/**
 * How much longer than the idle timeout a background task (a `pnpm check` left running, say) keeps
 * an idle session, whose end would kill it and the turn the agent opens when it finishes. Bounded,
 * because a dev server or a `tail -f` never finishes.
 */
export const BACKGROUND_TASK_GRACE = Duration.hours(1);

/** The most of a background shell's output kept and sent: the 8 KiB one read returns. */
export const BACKGROUND_OUTPUT_CHARS = 8_192;

export const feedLocked = <A, E, R>(rt: Runtime, effect: Effect.Effect<A, E, R>) =>
  rt.feedLock.withPermits(1)(effect);

/**
 * Another subsystem's code, whose failure is logged and never becomes the runtime's. An interrupt
 * alone is no failure: the server shutting down stops a callback under way, and says nothing wrong.
 */
export const guarded = (threadId: ThreadId, what: string, effect: Effect.Effect<void>) =>
  effect.pipe(
    Effect.catchCause((cause) =>
      (Cause.hasInterruptsOnly(cause)
        ? Effect.logDebug(`${what} interrupted`)
        : Effect.logWarning(`${what} failed`)
      ).pipe(Effect.annotateLogs({ threadId, cause: Cause.pretty(cause) })),
    ),
  );

/** Hooks belong to other subsystems (git checkpoints); their failures never fail a turn. */
export const runHook = (rt: Runtime, name: string, hook: Effect.Effect<void>) =>
  guarded(rt.threadId, `turn hook ${name}`, hook);

/** How a turn came to end: the adapter said so, or the host ended it itself and why. */
export type TurnEndOrigin = "adapter" | "recovered" | "sessionExit" | "sendFailed";

export const queueIndex = (rt: Runtime, itemId: QueueItemId) =>
  Effect.suspend(() => {
    const index = rt.queue.findIndex((item) => item.id === itemId);
    return index === -1
      ? Effect.fail(new NotFound({ entity: "queueItem", id: itemId }))
      : Effect.succeed(index);
  });

type DataChunk = Extract<GramUIMessageChunk, { type: `data-${string}` }>;
const isDataChunk = (chunk: GramUIMessageChunk): chunk is DataChunk =>
  chunk.type.startsWith("data-");

/** `message` with a `data-*` part replaced by type + id, or appended. */
export const withDataPart = (message: GramUIMessage, chunk: GramUIMessageChunk): GramUIMessage => {
  if (!isDataChunk(chunk)) return message;
  const { transient: _transient, ...part } = chunk;
  const { parts } = message;
  const index =
    part.id === undefined
      ? -1
      : parts.findIndex((p) => p.type === part.type && "id" in p && p.id === part.id);
  const next = index === -1 ? [...parts, part] : parts.map((p, i) => (i === index ? part : p));
  return { ...message, parts: next };
};

/** `thread.status` for `rt`, with its compaction while one is under way. */
export const statusEvent = (
  rt: Runtime,
  status: ThreadStatus,
  line: string | undefined,
): ServerEvent => ({
  type: "thread.status",
  threadId: rt.threadId,
  status,
  ...(line === undefined ? {} : { detail: line }),
  ...(rt.compaction === undefined ? {} : { compaction: rt.compaction }),
});

/** The top-level reply turn `turnId` streamed, finished or not; read before `finishTurn` drops it. */
/** What a session's `ended` says, kept for its exit to read (`handleSessionExit`). */
export const noteEnded = (rt: Runtime, event: typeof EndedEvent.Type): void => {
  rt.endedReason = event.reason;
  rt.agentKilled = event.killed === true;
  rt.agentEndedClean = event.clean === true;
  rt.restartedMachine = event.restartedMachine;
  rt.machineMoved = event.moved;
  rt.lostMachine = event.lostMachine;
};

/**
 * Whether a session that just ended leaves its thread at rest rather than in error: its agent
 * exited cleanly between turns (`EndedEvent.clean`), nothing stopped it on purpose or restarted
 * under it, and nothing waits to be sent. Reads the mark once.
 */
export const restsAfterExit = (rt: Runtime, ordinary: boolean): boolean => {
  const clean = rt.agentEndedClean === true;
  rt.agentEndedClean = false;
  return clean && ordinary && rt.turn === undefined && rt.queue.length === 0;
};

export const replyOf = (rt: Runtime, turnId: TurnId | undefined) =>
  turnId === undefined
    ? undefined
    : [...rt.open.values()].findLast((f) => !f.nested && f.turnId === turnId)?.messageId;

/**
 * The agent's compaction marker, saying it was Gram's idle compaction and that it completed, when
 * the running turn is one; any other chunk as it is.
 */
export const idleCompactionMarker = (
  rt: Runtime,
  chunk: GramUIMessageChunk,
): GramUIMessageChunk => {
  const idle = rt.turn?.idleCompaction;
  if (idle === undefined || chunk.type !== "data-compaction") return chunk;
  idle.compacted = true;
  return {
    ...chunk,
    data: {
      ...chunk.data,
      reason: "idle",
      outcome: "completed",
      ...(idle.workspaceId === undefined ? {} : { workspaceId: idle.workspaceId }),
    },
  };
};

/** Whether a close with `done`'s options did all that `wanted` asks of the checkout. */
export const coversRelease = (done: CloseThreadOptions, wanted: CloseThreadOptions) =>
  wanted.removeWorktree === undefined ||
  (done.removeWorktree !== undefined &&
    (wanted.permissionRules ?? []).every((rule) => done.permissionRules?.includes(rule)));

/**
 * Nothing running, queued or started: the state a guarded close (`onlyAtRest`) requires. Pending
 * requests are the store's, and the caller checks them. `afterError` counts a failed turn's `error`
 * status as at rest too. Holds the lock.
 */
export const atRest = (rt: Runtime, afterError = false): boolean =>
  (rt.status === "idle" ||
    rt.status === "cold" ||
    rt.status === "ended" ||
    (afterError && rt.status === "error")) &&
  rt.turn === undefined &&
  rt.queue.length === 0 &&
  rt.background.length === 0 &&
  !rt.activity.subagentsRunning;

/** What `ThreadRuntimes.relocate` refuses a thread with: its agent has work in the background. */
export const BACKGROUND_WORK = "the thread has work in the background";

/** A thread's runtime, made cold from the store the first time it is asked for. */
export type GetRuntime = (threadId: ThreadId) => Effect.Effect<Runtime, ThreadNotFound>;

/** What a session asked to open for a thread whose machine isn't named yet is told. */
export const AWAITS_MACHINE =
  "The thread's machine hasn't started yet. What is sent to it waits until it has.";

/** What a session asked to open, or a message sent here, for a thread that runs on a server is told. */
export const RUNS_ON_SERVER =
  "This thread runs on a server, not here: message it with send_message, or open it there.";
