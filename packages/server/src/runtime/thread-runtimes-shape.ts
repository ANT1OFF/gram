import type { CutTurn } from "./cut-at-boot.ts";
import type { OutwardTurn } from "./outward-turns.ts";
import type { ContinuationBudgetShape } from "./continuation-budget.ts";
import type { AskNote } from "../embedding/event-sink.ts";
import type {
  SessionMcpServer,
  ThreadId,
  TurnId,
  AgentUnavailable,
  InvalidState,
  NotFound,
  RequestId,
  RequestNotFound,
  QueueItemId,
  Checkout,
  ModelRef,
  SwitchNoteMode,
  PermissionMode,
  UserInput,
  Thread,
  GramUIMessage,
  SendResult,
  WorkerQuiet,
  ThreadBrowserStatus,
  ThreadNotFound,
  RequestAnswer,
  RespondManyResult,
  GitError,
  WorktreeDirty,
  CompletedReason,
  GramUIMessageChunk,
  MessageId,
  ThreadStatus,
  ThreadSummary,
  ThreadHistoryPage,
  ToolCallRef,
  ToolOutput,
  ToolOutputEvent,
  ApprovalRequest,
  RestartMidTurn,
  RestartSessionResult,
  StartSessionResult,
  HostId,
  AgentKind,
} from "@gram/contracts";
import type { HistoryRewind, ThreadStoreShape } from "../persistence/thread-store.ts";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { ResumeHold, QueueHold, SteerHold, TurnHold } from "./turn-holds.ts";
import type * as Scope from "effect/Scope";
import type { SideChatsShape } from "./side-chats.ts";
import type { ThreadReplay } from "../events/event-hub.ts";
import type { ServerApprovalAnswer } from "./server-approvals.ts";
import type {
  AgentSession,
  AppToolRegistryPort,
  CutOffBy,
  SteerOptions,
  SteerUnconfirmed,
  ToolAudience,
} from "@gram/agents";
import type { McpConfigChange } from "./session-restarts.ts";
import type { SessionPolicyPort } from "./session-policy.ts";
import type { SystemDelivery } from "./system-delivery.ts";
import type { HandoffLimit } from "./switch-handoff.ts";
import type { RuntimeObserver } from "./runtime-observer.ts";
import type { ApprovalReach } from "./answer-reach.ts";

/** How `ThreadRuntimes.steer` delivers: the agent's own options, and whether a card stops it. */
export interface ThreadSteerOptions extends SteerOptions {
  /**
   * The user's own word, from their composer: it goes in past a card the turn waits on (an
   * approval, a question). A plain steer waits in the agent for the tool call the card holds, so it
   * is read with the card's answer; an interrupt stops the turn, as Stop does, and the message goes
   * first in the queue. Without it such a turn refuses the steer, and Gram's own messages queue.
   */
  readonly pastCard?: boolean;
  /**
   * The text mustn't be lost whatever becomes of its sender or of Gram: it is on the stored queue
   * until it is sent, and a steer that doesn't land fails with `InvalidState.kept`, or as
   * `SteerUnconfirmed`, with Gram holding the message. The caller then never sends it again.
   */
  readonly keep?: boolean;
  /** The id the message gets, so its sender knows it in the turn it reaches. */
  readonly messageId?: QueueItemId;
}

export interface CreateThreadInput {
  /** A thread id chosen by the caller; a new one when absent. */
  readonly id?: ThreadId;
  readonly projectRoot: string;
  readonly checkout: Checkout;
  readonly model?: ModelRef;
  readonly mode?: PermissionMode;
  readonly title?: string;
  readonly input?: UserInput;
  /** An existing agent session to continue, e.g. one picked from `sessions.list`. */
  readonly resumeSessionId?: string;
  /** With `resumeSessionId`: the Codex home that session lives in, as `sessions.list` named it. */
  readonly codexHome?: NonNullable<Thread["codexHome"]>;
  /** A closed thread coming back under its own `id`: its kept messages and turns are put back. */
  readonly restoreClosedHistory?: boolean;
  /**
   * With `restoreClosedHistory`: what the closed thread was beyond its conversation, as it was
   * stored, put back in the row. Server-only; thread.create RPC accepts none of these fields.
   * Its bound PR can restore a worktree deleted since.
   */
  readonly kept?: Partial<
    Pick<
      Thread,
      | "userNamed"
      | "agentNamed"
      | "labels"
      | "pinned"
      | "boundPr"
      | "extraPrs"
      | "readableBy"
      | "readers"
      | "startedBy"
      | "transferredFrom"
      | "transferredTo"
    >
  >;
  /** Orchestration's fields, in the row from its first insert; only `orchestrator.open` gives a role. */
  readonly role?: NonNullable<Thread["role"]>;
  /** A memory update's machine on a server that runs nothing itself (`Thread.dreamHost`). */
  readonly dreamHost?: NonNullable<Thread["dreamHost"]>;
  readonly startsNoMachine?: NonNullable<Thread["startsNoMachine"]>;
  /** Machine the caller placed this thread on, for resolving family aliases when checkout lacks hostId. */
  readonly modelHostId?: HostId;
  readonly workspaceId?: NonNullable<Thread["workspaceId"]>;
  readonly spawnedBy?: NonNullable<Thread["spawnedBy"]>;
  readonly additionalDirectories?: ReadonlyArray<string>;
  /**
   * What the thread keeps of the profile it is started from (`Thread.profile`). Server-only: only
   * `thread.createFromProfile` gives one.
   */
  readonly profile?: NonNullable<Thread["profile"]>;
  /**
   * The thread waits for a machine to be named for it (`Thread.awaitingMachine`): no session opens
   * and its `input` waits in the queue until `relocate` places it. Server-only: only a start from
   * a profile gives one.
   */
  readonly awaitingMachine?: NonNullable<Thread["awaitingMachine"]>;
  /**
   * The thread runs on a server signed in to (`Thread.sentTo`): this record follows it and no
   * session opens here. Server-only: only `send_worker` gives one.
   */
  readonly sentTo?: NonNullable<Thread["sentTo"]>;
  /**
   * The one person who may see the thread (`Thread.readableBy`). A thread spawned by one that has
   * it, in a workspace whose orchestrator has it, or made in a tool call of an agent whose thread
   * has it, gets that one instead, whatever this says.
   */
  readonly readableBy?: string | undefined;
  /** Who else may read it, with `readableBy` (`Thread.readers`); inherited as `readableBy` is. */
  readonly readers?: ReadonlyArray<string> | undefined;
  /** Worktrees in other repos the thread holds beside `checkout` (`Thread.extraCheckouts`). */
  readonly extraCheckouts?: ReadonlyArray<Checkout>;
  /** Given the user's browser at spawn (`Thread.browser`); its session policy still decides. */
  readonly browser?: boolean;
  /**
   * Leaves a thread without `input` cold instead of opening its session now. An orchestrator's
   * session policy turns on a workspace slot it can only claim once the row exists, so its first
   * open has to wait for the claim.
   */
  readonly deferOpen?: boolean;
  /**
   * The thread is a branch of another (`ThreadRuntimes.branch`): what it records of that, its name
   * where neither a title nor an input gives one, and the messages it has from the first. An
   * `input` is kept with them, so that it is sent even where this server stops before it was.
   */
  readonly branched?: {
    readonly title: string;
    readonly forkedFrom: NonNullable<Thread["forkedFrom"]>;
    readonly branchedAt: NonNullable<Thread["branchedAt"]>;
    readonly from: ThreadId;
    readonly messages: ReadonlyArray<GramUIMessage>;
  };
}

/** What a caller checked of a thread, for an operation to refuse once it no longer holds. */
export interface ClaimGuard {
  /**
   * The checkout the caller checked: refuse unless the thread is still in it and follows no other,
   * since a move meanwhile would make it the wrong one to act on.
   */
  readonly expectedCheckout?: string;
  /** Refuse unless this still holds of the thread as stored, read under the runtime lock. */
  readonly stillHolds?: (thread: Thread) => boolean;
}

export interface CloseThreadOptions extends ClaimGuard {
  /** Also remove the thread's worktree; `force` discards uncommitted changes. */
  readonly removeWorktree?: { readonly force: boolean };
  readonly permissionRules?: ReadonlyArray<string>;
  /** Refuse with `InvalidState`, stopping nothing, unless the thread is at rest (`atRest`). */
  readonly onlyAtRest?: boolean;
}

/**
 * A rewind to an assistant message keeps it and resumes at its last agent message id. A rewind to
 * a user message drops it (edit / resend from there) and resumes at the previous message; with
 * no previous message the agent starts a fresh session.
 */
export type RewindPlan = HistoryRewind;

/** Where a fork branches off: the source thread and the message the forked conversation ends at. */
export interface ForkPlan {
  readonly source: Thread;
  readonly messageId: string;
  readonly role: GramUIMessage["role"];
  readonly turnId: TurnId | undefined;
  /** The fork point's last agent message id, where the forked agent session resumes. */
  readonly resumeAt: string;
}

export interface ForkOptions {
  readonly checkout: Checkout;
  readonly title?: string | undefined;
}

/**
 * One point of a thread to branch it at or take it back to. An agent's message is the last one
 * kept; a person's is left out with all after it.
 */
export interface ThreadPoint {
  readonly thread: Thread;
  /** The last message kept, or undefined when none is. */
  readonly upTo: string | undefined;
  /** The first message left out, or undefined when none is. */
  readonly from?: Pick<HistoryRewind, "messageId" | "role" | "turnId">;
  /** The checkpoints that hold the files of the point, the best first; none where none can. */
  readonly files: ReadonlyArray<string>;
  /** The point is inside a turn, where a person wrote to the agent at work: no files are saved. */
  readonly insideTurn: boolean;
  /** The point is the end of a thread at rest, so its files are the ones it has now. */
  readonly now: boolean;
  /** The agent's session that holds the point, and where in it. */
  readonly session:
    | {
        readonly agentSessionId: string;
        readonly resumeAt: string;
        readonly codexHome?: NonNullable<Thread["codexHome"]>;
      }
    | undefined;
  /** Whether that session goes on, or a new one is told the turns that are kept. */
  readonly conversation: "kept" | "retold";
  /** What the thread held last when it was looked at: `rewindTo` refuses once that changed. */
  readonly seen: string;
}

export interface BranchOptions {
  readonly id: ThreadId;
  readonly projectRoot: string;
  /** Where the branch works: worktrees of its own on its source's machine. */
  readonly place: Pick<CreateThreadInput, "checkout" | "extraCheckouts" | "additionalDirectories">;
  readonly files: "point" | "latest";
  readonly title?: string | undefined;
  readonly model?: ModelRef | undefined;
  readonly mode?: PermissionMode | undefined;
  /** Sent as its first message; without it, the branch waits. */
  readonly input?: UserInput | undefined;
  readonly privacy?: Pick<CreateThreadInput, "readableBy" | "readers"> | undefined;
}

/**
 * Folds `next` into a queued input from the same sender. `queuedAt` is when the item was queued and
 * `messages` how many it already holds, both as the runtime saw them since the server started: an
 * item queued before that is one message of unknown age.
 */
export type JoinQueued = (
  queued: {
    readonly input: UserInput;
    readonly queuedAt: number | undefined;
    readonly messages: number;
  },
  next: UserInput,
  now: number,
) => UserInput;

export interface JoinResult extends SendResult {
  /** Set when the input joined a queued item rather than queueing one of its own. */
  readonly joined?: { readonly queuedAt: number | undefined } | undefined;
}

export interface NoticeResult extends SendResult {
  /** The running turn took it mid-turn. */
  readonly steered: boolean;
  /** It took the place of an earlier notice with the same key that was still queued. */
  readonly replaced: boolean;
}

/** A turn under way (`liveTurns`). `seq` moves whenever its feed does. */
export interface LiveTurn {
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  readonly seq: number;
  /** Its own messages still open, in order: a subagent's are left out. */
  readonly messages: ReadonlyArray<{
    readonly id: MessageId;
    readonly metadata: Readonly<Record<string, unknown>> | undefined;
    readonly parts: GramUIMessage["parts"];
  }>;
}

export interface ThreadRuntimesShape {
  /** Questions beside a thread, answered by a read-only session of their own. */
  readonly sideChats: SideChatsShape;
  /** The current silent-tool condition; absent once the turn streams again or ends. */
  quiet(threadId: ThreadId): Effect.Effect<WorkerQuiet | undefined, ThreadNotFound>;
  /** The agent is compacting its context, which streams nothing and may take a minute. */
  compacting(threadId: ThreadId): Effect.Effect<boolean, ThreadNotFound>;
  /** The live activity line while it is busy ("Running uv run pytest"), as its status shows it. */
  activity(threadId: ThreadId): Effect.Effect<string | undefined, ThreadNotFound>;
  create(input: CreateThreadInput): Effect.Effect<Thread, AgentUnavailable | InvalidState>;
  /**
   * Sends now when idle; otherwise joins the runtime-owned queue, sent on the next idle. The agent
   * gets the note on Waiting on you with it, when there is news, as it is sent.
   */
  send(
    threadId: ThreadId,
    input: UserInput,
  ): Effect.Effect<SendResult, ThreadNotFound | InvalidState | AgentUnavailable>;
  /**
   * `send` for a message from another thread. While the thread is busy, an input whose `origin`
   * names the same sender as the queue's last item joins that item through `join` instead of
   * queueing behind it. An item without an `origin` is the user's and is never joined, and neither
   * is a notice or an item something else was queued after, so the queue keeps its order.
   * `joinsWith` replaces the same-sender rule for input that has no sender, such as answers from
   * the Work list: the last item is joined when it says so of that item as it is then, under the lock.
   */
  sendOrJoin(
    threadId: ThreadId,
    input: UserInput,
    join: JoinQueued,
    joinsWith?: (queued: UserInput) => boolean,
  ): Effect.Effect<JoinResult, ThreadNotFound | InvalidState | AgentUnavailable>;
  /**
   * Delivers input into the running turn. A steer cancels nothing: it lands once the tool call or
   * batch under way finishes. With `interrupt`, the turn stops now (cutting off its tool calls)
   * and the agent answers the input; refused where the agent can't (`steerInterrupt`). A turn
   * waiting on a card refuses it unless `pastCard` says it is the user's own word.
   */
  steer(
    threadId: ThreadId,
    input: UserInput,
    options?: ThreadSteerOptions,
  ): Effect.Effect<void, ThreadNotFound | InvalidState | SteerUnconfirmed>;
  /**
   * Delivers a server-authored notice (a PR monitor's). It is steered, cancelling nothing, into a
   * `running` turn whose agent can take mid-turn input; anything else (a turn waiting on the user,
   * an agent that can't steer, idle compaction, a thread at rest) takes it as `send` does, and so
   * does a steer the agent refuses. `options.steer: false` queues it for the end of a running turn
   * instead. `options.steer: "only"` delivers it only to a turn that accepts steering. `key`
   * names what the notice is about, so a newer one replaces an older one with the same key still
   * in the queue, in its place, and the thread only ever reads the newest. It isn't steered past
   * something queued behind that older one. Nothing else in the queue
   * is touched, and an item the user has edited is theirs and no longer replaced. Keys live in
   * memory, so an item queued before a restart is never replaced. Observers don't hear of it as
   * input the user typed.
   */
  sendNotice(
    threadId: ThreadId,
    key: string,
    input: UserInput,
    options?: { readonly steer?: boolean | "only" },
  ): Effect.Effect<NoticeResult, ThreadNotFound | InvalidState | AgentUnavailable>;
  /** Takes every notice `sendNotice` queued under a key `drop` picks out of the queue. */
  dropNotices(threadId: ThreadId, drop: (key: string) => boolean): Effect.Effect<void>;
  /**
   * Stops a launch before dispatch (`launch`) or interrupts the running turn, recovering it on
   * timeout. Once asked, it is carried out even if the caller goes away.
   */
  interrupt(
    threadId: ThreadId,
    options?: {
      readonly turnId?: TurnId;
      /**
       * A person's Stop: a wait on a provider limit ends too, as `cancelLimitWait` ends it, so
       * nothing resumes the thread on its own afterwards.
       */
      readonly endLimitWait?: boolean;
      /**
       * Who stopped it, told to the agent with its next input so a call the stop cut off doesn't
       * read as refused. Absent, the agent is told nothing.
       */
      readonly by?: CutOffBy;
      /**
       * Whether a message still waiting for the session to open is stopped too. It is when the stop
       * says who asked (`by`); a stop Gram makes for its own upkeep leaves it to be sent.
       */
      readonly launch?: boolean;
    },
  ): Effect.Effect<void, ThreadNotFound>;
  /**
   * Asks the open turn to stop at its next tool boundary, never interrupting it: the session's
   * tool gate closes, so every call from now on is refused with `PAUSE_STOP_TEXT` (with no gate the
   * words are steered in), a call already running finishes, and the agent ends its turn itself. A
   * card waiting on the user stays theirs to answer. The session keeps the conversation, and
   * background tasks keep running. `true` when a turn was open.
   */
  stopAtToolBoundary(threadId: ThreadId): Effect.Effect<boolean, ThreadNotFound>;
  /** Whether a queue hold (`holdQueues`) keeps the thread's queued input from starting a turn now. */
  queueHoldsFor(threadId: ThreadId): Effect.Effect<boolean>;
  /** Resumes a thread waiting out a limit now, as its timer would; nothing without a wait. */
  resumeLimitWait(threadId: ThreadId): Effect.Effect<void, ThreadNotFound>;
  /**
   * The login `agent` runs on at `host` was replaced: its sessions there reopen at their next turn
   * boundary, in fresh processes that read the new login, and its waits held there try once now,
   * staggered; one refused again holds to the reset the refusal names.
   */
  credentialsChanged(host: HostId, agent: AgentKind): Effect.Effect<void>;
  /**
   * An orchestrator's resume of a thread held at a limit: it tries its turn once in a fresh
   * session, in batches as a reset's resume goes (the first at once), and holds again if refused.
   * When it goes, or undefined when nothing holds it (or the user cancelled the wait).
   */
  tryLimitWait(threadId: ThreadId): Effect.Effect<number | undefined, ThreadNotFound>;
  /** Stops a thread's limit wait: no resume comes, and it stands failed until the user sends. */
  cancelLimitWait(threadId: ThreadId): Effect.Effect<void, ThreadNotFound>;
  /** Adds a hold every timed resume asks first, for as long as the scope lasts. */
  holdResumes(hold: ResumeHold): Effect.Effect<void, never, Scope.Scope>;
  /** Adds a hold an idle thread asks before its queue starts a turn, for as long as the scope lasts. */
  holdQueues(hold: QueueHold): Effect.Effect<void, never, Scope.Scope>;
  /** Adds a hold a turn the agent opens by itself asks, for as long as the scope lasts. */
  holdAgentTurns(hold: TurnHold): Effect.Effect<void, never, Scope.Scope>;
  /** Adds a hold a system delivery asks before it joins a running turn, for as long as the scope lasts. */
  holdSteers(hold: SteerHold): Effect.Effect<void, never, Scope.Scope>;
  /** Sends what a queue hold kept waiting, now that it lets go; nothing when the queue is empty. */
  releaseQueue(threadId: ThreadId): Effect.Effect<void>;
  /**
   * Stops the thread's session, ending any turn as interrupted, once its folder is gone: an agent
   * left running in a deleted folder fails every tool. The thread goes cold, and is told when a
   * turn was cut short. Nothing happens while the folder is there, or with no session.
   */
  stopInMissingFolder(threadId: ThreadId): Effect.Effect<void>;
  /** Stops one of the session's background tasks; `NotFound` when it isn't running. */
  stopTask(
    threadId: ThreadId,
    taskId: string,
  ): Effect.Effect<void, ThreadNotFound | NotFound | InvalidState>;
  /**
   * With `shown`, the card's key as the answer was given for it (`PendingRequest.shown`): a card
   * put up again under the id since refuses it, `RequestNotFound`.
   */
  respond(
    threadId: ThreadId,
    requestId: RequestId,
    answer: RequestAnswer,
    shown?: string,
  ): Effect.Effect<void, ThreadNotFound | RequestNotFound | InvalidState>;
  /**
   * `respond` for each answer in turn, one after the other, so an inbox can answer a group of
   * requests in one call. One that fails says why in its own row and the rest still go; the
   * effect itself never fails.
   */
  respondMany(
    answers: ReadonlyArray<{
      readonly threadId: ThreadId;
      readonly requestId: RequestId;
      readonly answer: RequestAnswer;
      readonly shown?: string | undefined;
    }>,
  ): Effect.Effect<ReadonlyArray<RespondManyResult>>;
  /**
   * A live session is asked first and the mode is only recorded once it accepts, so the thread
   * never shows a mode its agent refused. `InvalidState` carries the agent's reason.
   */
  setMode(
    threadId: ThreadId,
    mode: PermissionMode,
  ): Effect.Effect<void, ThreadNotFound | InvalidState>;
  setModel(
    threadId: ThreadId,
    model: ModelRef,
  ): Effect.Effect<void, ThreadNotFound | AgentUnavailable | InvalidState>;
  /** Persists a thread edit, publishes `thread.upsert`, and applies pin/park side effects. */
  updateThread: ThreadStoreShape["updateThread"];
  /** `updateThread` that records a merge decision with the edit (`ThreadStore.updateThreadDeciding`). */
  updateThreadDeciding: ThreadStoreShape["updateThreadDeciding"];
  /**
   * Stops the session, releases the checkout, then removes the thread. A thread has one close at a
   * time: a caller that comes while one runs waits for it and, should it fail, tries its own with
   * its own options. One that succeeded without the worktree removal a waiting caller asked for
   * fails that caller with `InvalidState`. Interrupting a caller leaves the close to finish.
   */
  close(
    threadId: ThreadId,
    options?: CloseThreadOptions,
  ): Effect.Effect<void, ThreadNotFound | GitError | WorktreeDirty | InvalidState>;
  /**
   * Runs `release` once no close of the thread is running: at once, or when the running one ends.
   * For what a caller holds around `close` (a git watcher, the terminal gate), whose wait for it may
   * be interrupted while the close goes on.
   */
  releaseAfterClose(threadId: ThreadId, release: Effect.Effect<void>): Effect.Effect<void>;
  editQueued(
    threadId: ThreadId,
    itemId: QueueItemId,
    input: UserInput,
  ): Effect.Effect<void, ThreadNotFound | NotFound>;
  /** `itemIds` must list every queued item exactly once. */
  reorderQueue(
    threadId: ThreadId,
    itemIds: ReadonlyArray<QueueItemId>,
  ): Effect.Effect<void, ThreadNotFound | InvalidState>;
  removeQueued(
    threadId: ThreadId,
    itemId: QueueItemId,
  ): Effect.Effect<void, ThreadNotFound | NotFound>;
  /**
   * Takes back the one message `itemId` (`QueuedAs`) if the agent wasn't given it yet, queued or
   * waiting for the session to open. Nothing else in the queue is touched.
   */
  withdrawUnsent(threadId: ThreadId, itemId: QueueItemId): Effect.Effect<void, ThreadNotFound>;
  /**
   * Injects a queued item into the running turn instead of waiting for the turn to end. The item
   * leaves the queue only once the agent has taken it, so a rejected steer loses nothing. With
   * nothing running, it is sent now, ahead of the rest of the queue.
   */
  steerQueued(
    threadId: ThreadId,
    itemId: QueueItemId,
  ): Effect.Effect<void, ThreadNotFound | NotFound | InvalidState>;
  /** Sets or clears `completedAt`, the only settle marker, with its reason. */
  markCompleted(
    threadId: ThreadId,
    reason: CompletedReason | undefined,
  ): Effect.Effect<Thread, ThreadNotFound>;
  /**
   * Edits the thread's completion as the store's transaction reads it (`updateCompletion`), and
   * publishes the thread when `f` changed it; `f` returns `undefined` to leave it be.
   */
  updateCompletion(
    threadId: ThreadId,
    f: (thread: Thread) => Thread | undefined,
  ): Effect.Effect<{ readonly thread: Thread; readonly changed: boolean }, ThreadNotFound>;
  /** Appends a data part (from an app tool) to the in-flight message, or to a new message. */
  emitChunk(
    threadId: ThreadId,
    chunk: GramUIMessageChunk,
  ): Effect.Effect<MessageId, ThreadNotFound>;
  /**
   * Runs `effect` under the thread's lock while it is at rest (a failed turn's `error` included):
   * nothing running, queued, waiting on the user or being worked on, and the agent idle. Sends and
   * system deliveries wait for it rather than being refused. `receipt` may give a data part to append
   * before the lock is released, so it lands ahead of whatever runs next. Refused with
   * `InvalidState`, running nothing, when the thread isn't at rest. For short work on its checkout,
   * such as undoing a turn's edits.
   */
  whileIdle<A, E, R>(
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
    receipt?: (a: A) => GramUIMessageChunk | undefined,
  ): Effect.Effect<A, E | ThreadNotFound | InvalidState, R>;
  /** Replaces a data part by type + id in `messageId`, in flight or finished. */
  updateDataPart(
    threadId: ThreadId,
    messageId: string,
    chunk: GramUIMessageChunk,
  ): Effect.Effect<void, ThreadNotFound>;
  status(threadId: ThreadId): Effect.Effect<ThreadStatus, ThreadNotFound>;
  /**
   * Runs `effect` while the thread stays at rest: refuses with `InvalidState`, running nothing,
   * unless it is cold (no session, so no agent can start anything of its own) and at rest by the
   * test `onlyAtRest` closes by, pending requests included; likewise when `guard` no longer holds.
   * Until `effect` ends, sends are turned away and system deliveries wait. For work on its checkout
   * nobody asked of the thread by name.
   */
  whileAtRest<A, E, R>(
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
    guard?: ClaimGuard,
  ): Effect.Effect<A, E | ThreadNotFound | InvalidState, R>;
  readonly snapshot: Effect.Effect<ReadonlyArray<ThreadSummary>>;
  /** One thread's entry in `snapshot`, without building the others'; `undefined` when not found. */
  summaryOf(threadId: ThreadId): Effect.Effect<ThreadSummary | undefined>;
  /**
   * The input written for the thread that its agent hasn't read yet: what waits in its queue, and
   * what was steered into the open turn since its last tool result, which the agent reads only
   * once the tool calls under way return. Notices count as much as anyone's words; the caller
   * picks by `author` and `origin`. Empty for an unknown thread.
   */
  unreadInput(threadId: ThreadId): Effect.Effect<ReadonlyArray<UserInput>>;
  /**
   * The turns this server closed at boot because the previous run was cut off in them, with those
   * an earlier boot closed but stopped before telling of (`CutAtBootRecord`) while each is still
   * its thread's last turn.
   */
  readonly cutAtBoot: ReadonlyArray<CutTurn>;
  /**
   * What the record kept of what `threadId`'s turn in `cutAtBoot` did outwardly (`OutwardTurns`);
   * `undefined` when it has no cut turn, or no record covers that turn.
   */
  readonly cutOutward?: (threadId: ThreadId) => OutwardTurn | undefined;
  /** Forgets the earlier boots' cut turns, once this boot has told of `cutAtBoot`. */
  readonly settleCutAtBoot?: Effect.Effect<void>;
  /** The one budget for every continuation Gram makes on its own, kept across its restarts. */
  readonly continuationBudget?: ContinuationBudgetShape;
  /**
   * Sends what the previous run left queued in each thread that isn't archived, opening its
   * session. Run once at boot, after the session policy is set; an archived thread's queue waits
   * for it to come back. So does the queue of one whose agent can't run its model, for a day after
   * it last tried (`restsOnModelUntil`), here and in `sendQueuedOn`: a send by a person, or another model, tries at once.
   */
  readonly sendQueuedAtBoot: Effect.Effect<void>;
  /**
   * Sends what waits queued in each thread that isn't archived and runs on `hostId`, once that
   * machine is connected: a send while it was offline failed and kept the message queued.
   */
  readonly sendQueuedOn: (hostId: HostId) => Effect.Effect<void>;
  /**
   * Says on each thread that isn't archived, ran on `hostId` and has messages queued that they
   * weren't delivered, once that machine is removed for good; nothing while it is still known.
   * Neither a boot nor the same machine's joining again sends them then: they may be long out of
   * date. Moving the thread does, and so does the next message to it.
   */
  readonly leaveUnsentOn: (hostId: HostId) => Effect.Effect<void>;
  /**
   * How many threads a quit would cut off: with a turn open (running, or waiting on an approval or an
   * answer), or with a background shell, subagent or monitor still going. Terminal tabs aren't
   * runtimes; `app.diagnostics` adds those.
   */
  readonly working: Effect.Effect<ReadonlyArray<ThreadId>>;
  /** The threads with a background shell, subagent or monitor still going, in a turn or after it. */
  readonly workingAfterTurn: Effect.Effect<ReadonlyArray<ThreadId>>;
  /** Each open agent session's own OS process, where the agent runs one locally. */
  readonly processIds: Effect.Effect<ReadonlyArray<readonly [ThreadId, number]>>;
  /**
   * Stops every agent session for the server's shutdown. From then on sends are refused and no
   * session opens. A turn this cuts off keeps what it streamed but is itself left open, as a kill
   * leaves it, so the next boot records it interrupted and continues it (`cutAtBoot`): finished
   * now, it would read as an error and run its end checkpoint, whose git calls can outlast a quit.
   */
  readonly shutdown: Effect.Effect<void>;
  /** Refuses sends and new sessions from now on, as `shutdown` does, without stopping any. */
  readonly stopAccepting: Effect.Effect<void>;
  /** How many agent sessions are open. */
  readonly openSessions: Effect.Effect<number>;
  /**
   * What a subscription starts with: the last `FEED_WINDOW_TURNS` turns. With `afterRev`, only the
   * messages written since, from `from` on, when that is a revision the thread can resume from and
   * no more than `RESUME_MAX_MESSAGES` changed.
   */
  replay(
    threadId: ThreadId,
    afterRev?: number,
    from?: string,
  ): Effect.Effect<ThreadReplay, ThreadNotFound>;
  /** A page of the thread's history before `before`, for a feed scrolled back to its start. */
  history(threadId: ThreadId, before: string): Effect.Effect<ThreadHistoryPage, ThreadNotFound>;
  /** What the named tool calls returned, whole, for a feed that left it out (`deferOutputs`). */
  toolOutputs(
    threadId: ThreadId,
    calls: ReadonlyArray<ToolCallRef>,
  ): Effect.Effect<ReadonlyArray<ToolOutput>, ThreadNotFound>;
  /**
   * A running call's output as it comes, at most every `TOOL_OUTPUT_EVERY`, until the call ends:
   * `toolOutputs` has what it then returned. Nothing is read or sent for a call nobody watches.
   */
  watchToolOutput(
    threadId: ThreadId,
    call: ToolCallRef,
  ): Stream.Stream<ToolOutputEvent, ThreadNotFound>;
  /**
   * The thread's messages still streaming, as they stand now: their parts are stored
   * up to `SAVE_WITHIN` after they complete, so what is stored can be behind. Empty for a thread at rest.
   */
  readonly liveMessages: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<GramUIMessage>>;
  /** The turns under way, with what each has written so far. Read-only: nothing is copied. */
  readonly liveTurns: Effect.Effect<ReadonlyArray<LiveTurn>>;
  /** Threads whose commands are running or returned since the caller's observation. */
  readonly commandThreadsOn: (
    host: HostId,
    since: number,
  ) => Effect.Effect<ReadonlyArray<ThreadId>>;
  /** Validates a rewind to `messageId` and works out where the agent resumes. */
  rewindTarget(
    threadId: ThreadId,
    messageId: string,
  ): Effect.Effect<RewindPlan, ThreadNotFound | InvalidState>;
  /**
   * Drops the conversation past the plan's message, republishes the history, and reopens the agent
   * at `resumeAt` (or fresh). An optional trusted checkpoint effect runs only after final
   * provenance admission in the same SQL transaction, before commit and feed publication.
   */
  rewind(
    threadId: ThreadId,
    plan: RewindPlan,
    restoreFiles?: Effect.Effect<void, GitError>,
  ): Effect.Effect<void, ThreadNotFound | InvalidState | GitError>;
  /** Validates forking `threadId` at `messageId`, or at its latest message. */
  forkTarget(
    threadId: ThreadId,
    messageId: string | undefined,
  ): Effect.Effect<ForkPlan, ThreadNotFound | InvalidState>;
  /**
   * Creates the fork in `checkout` with the conversation up to the plan's message. A checkout with
   * an open session is refused. The fork's agent session opens on its first send, forking the
   * source session at `resumeAt`.
   */
  fork(plan: ForkPlan, options: ForkOptions): Effect.Effect<Thread, InvalidState>;
  /**
   * Where a thread is branched: at `messageId`, or after its last settled message. A thread at work
   * can be, at any message before its running turn. Given a `model` of another agent, the branch is
   * told the conversation. Refused in words for a thread that isn't a coding thread of its own.
   */
  branchPoint(
    threadId: ThreadId,
    messageId: string | undefined,
    model?: ModelRef,
  ): Effect.Effect<ThreadPoint, ThreadNotFound | InvalidState>;
  /** Makes the branch, idle unless it is given an `input`. Its source is read and never changed. */
  branch(
    point: ThreadPoint,
    options: BranchOptions,
  ): Effect.Effect<Thread, InvalidState | AgentUnavailable>;
  /** Waits until the files of the thread's last turn are saved, or won't be: that outlasts the turn. */
  filesSettled(threadId: ThreadId): Effect.Effect<void>;
  /** Where `rewindTo` takes a thread back to; refused in words while it is at work. */
  rewindPoint(
    threadId: ThreadId,
    messageId: string,
  ): Effect.Effect<ThreadPoint, ThreadNotFound | InvalidState>;
  /**
   * Takes the thread back to the point for good, and leaves it without a session until it is next
   * written to. What waited to be sent goes too. Refused where the thread went on since the point. `files.put` puts its files back first, with the thread held at rest; `files.back`
   * undoes that where the conversation then can't be cut.
   */
  rewindTo(
    point: ThreadPoint,
    files?: {
      readonly put: Effect.Effect<void, GitError>;
      readonly back: Effect.Effect<void>;
    },
  ): Effect.Effect<void, ThreadNotFound | InvalidState | GitError>;
  /**
   * Sets the checkout the thread is working in without touching its session (`undefined`, or its own
   * checkout, returns it there) and publishes `thread.upsert`. The path for followed worktree moves;
   * app tools that relocate the session use `moveCheckout`.
   */
  setCurrentCheckout(
    threadId: ThreadId,
    checkout: Checkout | undefined,
  ): Effect.Effect<Thread, ThreadNotFound>;
  /**
   * Raises an approval card that the server answers itself, for app tool calls, whatever the agent.
   * Waits for `respond`; the turn ending or the session closing denies it. `decided` is what the
   * decision hook said in asking for it, which the card's `ask.opened` carries to the host so the
   * host can take the answer as the approval it asked for. `reach` is who may answer it beyond
   * those who may reach the thread (`ApprovalReach`), checked wherever the answer comes from.
   */
  requestApproval(
    threadId: ThreadId,
    reach: ApprovalReach,
    request: Omit<ApprovalRequest, "kind" | "id">,
    decided?: AskNote,
  ): Effect.Effect<ServerApprovalAnswer, ThreadNotFound>;
  /** The live agent session, for app tools that drive it directly. */
  session(threadId: ThreadId): Effect.Effect<AgentSession, ThreadNotFound | InvalidState>;
  /**
   * Moves the thread to `checkout`, dropping any followed worktree. A live session reopens there once
   * it's idle.
   */
  moveCheckout(threadId: ThreadId, checkout: Checkout): Effect.Effect<Thread, ThreadNotFound>;
  /** Grants the agent extra folders: live when the host can, otherwise on reopen once idle. */
  addDirectories(
    threadId: ThreadId,
    paths: ReadonlyArray<string>,
  ): Effect.Effect<Thread, ThreadNotFound>;
  /**
   * Reopens a live session once it's idle so it reloads its config (MCP servers), resuming the
   * conversation; one still opening reopens at its first idle, since it read the old config.
   * `noSession` when nothing is open or opening; the next session loads the config anyway.
   */
  reloadSession(threadId: ThreadId): Effect.Effect<"reopening" | "noSession", ThreadNotFound>;
  /**
   * Restarts the thread's agent session so the agent reads its setup from disk again: the host drops
   * what it keeps across sessions for the thread's profile (`AgentHost.reloadConfig`), the session
   * stops by the path an eviction takes and opens again on the same conversation, and the transcript
   * gets a `session-restart` marker once it is up. A running turn is waited for, or with `interrupt`
   * ended as interrupted first. With no session open, a thread with a conversation has one opened
   * (the retry after a failed restart); one without answers `noSession`. Refused once the thread is
   * closing or ended, while its session starts, while its checkout is reserved, and when its folder
   * is gone.
   */
  restartSession(
    threadId: ThreadId,
    midTurn?: RestartMidTurn,
    askedBy?: CutOffBy,
  ): Effect.Effect<RestartSessionResult, ThreadNotFound | InvalidState>;
  /**
   * Puts the thread's agent session to rest by the path an eviction takes, when it is idle, or its
   * last turn failed, with nothing running under it: the conversation stays, and its next message
   * opens a session on it again: `rested`. What waited for an agent that can't run its model
   * (`restsOnModelUntil`) stays queued. `none` for a thread with no session open, and `working` for one that is at
   * work, waits on the user, is starting or has something waiting to go, which is left as it is.
   * With `keepingCards`, a turn that only waits on cards that outlive it is ended too: they stay
   * open, and their answer opens a session that goes on with it.
   */
  restSession(
    threadId: ThreadId,
    options?: { readonly keepingCards?: boolean | undefined },
  ): Effect.Effect<"rested" | "none" | "working">;
  /**
   * `restSession`, then `then` under the thread's lock when the thread is not at work, so no send
   * lands between the rest and what `then` writes: `working` and no `value` otherwise. A thread
   * with no runtime yet gets one, so a send to it waits for the lock too.
   */
  restSessionThen<A, E>(
    threadId: ThreadId,
    then: Effect.Effect<A, E>,
  ): Effect.Effect<
    { readonly state: "rested" | "none" | "working"; readonly value?: A },
    E | ThreadNotFound
  >;
  /**
   * Places the thread on the checkout `prepare` makes, its old placement being `from`, with
   * nothing of it running on the old one: claimed under the thread's lock first, so no send,
   * delivery, turn or session starts until it lets go (a send meanwhile is refused); then any
   * session stops, an idle one or one only opening for a message (which goes back to the queue);
   * then `prepare` runs; then, under the lock again, the checkout changes only if nothing started
   * meanwhile and the thread is still at `from`. Refused for a thread at work, closing or claimed
   * already. Once it lets go, deliveries and the queue go on, where the thread is placed now.
   *
   * A thread waiting for its machine (`Thread.awaitingMachine`) is placed for the first time this
   * way: the wait ends as the checkout is written, in one write, and what waited in its queue is
   * sent from the placement it now has.
   */
  relocate<E>(
    threadId: ThreadId,
    plan: {
      readonly from: Checkout;
      readonly prepare: Effect.Effect<Checkout, E>;
      /**
       * The old placement is gone for good: a thread at work there is not refused, and its turn
       * ends as interrupted when its session stops.
       */
      readonly endWork?: boolean;
      /**
       * What else of the thread's record follows the placement, written in the same write as the
       * checkout: its other folders, its place on the machine, what the move left behind. Read
       * once `prepare` has run. The checkout is always the one `prepare` made.
       */
      readonly rewrite?: (thread: Thread) => Thread;
    },
  ): Effect.Effect<Thread, ThreadNotFound | InvalidState | E>;
  /**
   * Opens a cold or evicted thread's agent session with no turn and no prompt, by the path creating
   * a thread takes, so what the session reports can be shown: the Connectors tab asks when it is
   * shown. The session connects the thread's MCP servers exactly as its next message would, which
   * is the thread starting itself, not a reader looking: readers still connect nothing. `open` when
   * a session is open or opening already; it is evicted when idle like any other. Refused once the
   * thread is closing or ended, for an archived thread and a dream, while its checkout is reserved,
   * while input waits in its queue, and when its folder is gone. A paused workspace is the caller's
   * to ask about.
   */
  startSession(
    threadId: ThreadId,
  ): Effect.Effect<StartSessionResult, ThreadNotFound | InvalidState>;
  /**
   * An agent's MCP config changed (`change`): unless `agents.restartOnMcpChange` is off, each live
   * session it reaches restarts as `restartSession` does, with a `mcpConfig` divider, once it has
   * no turn open, nothing queued or waiting to be delivered, no request open and no background task
   * running. The host drops what it keeps once per profile now, so a session opened from here on
   * reads the new config. Until its restart a thread's summary carries `pendingRestart`; a session
   * that ends first needs nothing, and loses it. Returns the threads marked.
   */
  mcpConfigChanged(change: McpConfigChange): Effect.Effect<ReadonlyArray<ThreadId>>;
  /**
   * Forgets the thread's agent session and opens a fresh one in its place: the same thread,
   * transcript and queue, a new `agentSessionId`, and nothing of the old conversation in the agent's
   * context. Returns the id it replaced, whose transcript is left where
   * it is. Refused while a turn is open, while the session is starting or waits on a request, once
   * the thread has ended, and for a fork, which would reopen by forking its source again. Messages
   * from before it can no longer be rewound or forked to: see `beforeHandoff`.
   */
  claimSessionSwitch(
    threadId: ThreadId,
    change: NonNullable<Thread["sessionSwitch"]>,
  ): Effect.Effect<Thread, ThreadNotFound | InvalidState>;
  switchSession(
    threadId: ThreadId,
    attemptId: string,
  ): Effect.Effect<string | undefined, ThreadNotFound | InvalidState | AgentUnavailable>;
  cancelSessionSwitch(
    threadId: ThreadId,
    attemptId: string,
  ): Effect.Effect<void, ThreadNotFound | InvalidState>;
  releaseSwitch(
    threadId: ThreadId,
    attemptId: string,
  ): Effect.Effect<void, ThreadNotFound | InvalidState>;
  /**
   * Stops the thread's session and opens a new one that remembers nothing of it, in the same
   * thread and checkout. With `model`, the new one opens on it, another agent's or account's
   * included: the thread's model becomes it. Nothing carries over but what the caller gives the
   * new session, and with `carryTurns` the thread's recent turns, which it reads ahead of its first
   * input (`renderFreshOn`). `clearWait` ends a wait on the account it leaves and `dropBackup`
   * takes the backup off a wait it keeps, each in the write that saves the model. Returns the
   * session left behind.
   */
  freshSession(
    threadId: ThreadId,
    model?: ModelRef,
    options?: {
      readonly carryTurns?: boolean;
      /** With `carryTurns`, on another agent: `renderFacts`'s, and twice the turns go over. */
      readonly facts?: string;
      readonly clearWait?: boolean;
      readonly dropBackup?: boolean;
    },
  ): Effect.Effect<string | undefined, ThreadNotFound | InvalidState>;
  /**
   * Starts a plain thread or worker fresh on `model`, in the same thread and checkout: for a model
   * its session can't carry over to (`switchAgent` refuses it: OpenCode, a gateway account,
   * another machine, Windows). Its session stops, a new one opens on `model` and reads the
   * thread's recent turns ahead of its first input, on another agent with Gram's facts about the
   * thread, and a divider marks it. `InvalidState` while it
   * can't (a turn, background work, a switch, an unlisted model), with why. The orchestrator's
   * goes through its handoff.
   */
  startFreshOn(
    threadId: ThreadId,
    model: ModelRef,
  ): Effect.Effect<Thread, ThreadNotFound | InvalidState>;
  /**
   * Moves a plain thread or worker to the other agent, on `target`: claimed and refused as
   * `agent-switch.ts` says; the old session asked for a handoff note in one last turn (unless
   * `note` is false, or the thread is out of usage or errored: limit mode); then stopped, reopened
   * fresh on the target, marked in the transcript with a `switch` handoff, given the handoff
   * (`switch-handoff.ts`) as its first turn and released once that turn ends, in the background.
   * Returns the claimed thread. A failed switch is tried again onto `target`. The orchestrator's
   * goes through its own handoff.
   */
  switchAgent(
    threadId: ThreadId,
    target: ModelRef,
    options?: { readonly note?: boolean },
  ): Effect.Effect<Thread, ThreadNotFound | InvalidState | AgentUnavailable>;
  /**
   * How an orchestrator's switch writes its handoff note, by the rule any thread's switch uses:
   * limit mode when the agent's own usage-limit reports say it is out of usage, or its last turn
   * failed; else the checkpoint's note, unless `wanted` is false. Never read from credentials.
   */
  switchNotePlan(
    threadId: ThreadId,
    wanted: boolean,
  ): Effect.Effect<
    { readonly mode: SwitchNoteMode; readonly limit?: HandoffLimit | undefined },
    ThreadNotFound
  >;
  /**
   * Settles a switch whose new session is confirmed (`ready`), in the background, as any thread's
   * is: the old account's limit wait ends, the handoff is given (the orchestrator's boot digest,
   * by its session policy) ahead of anything held, and the claim lets go once the agent took it
   * and its turn ended. Nothing for a thread without such a switch.
   */
  handOverSwitch(threadId: ThreadId): Effect.Effect<void>;
  /** Late-bound: the app-tool registry depends on this service. */
  setAppTools(port: AppToolRegistryPort): Effect.Effect<void>;
  /** Late-bound like `setAppTools`: what a thread's role adds to its sessions. Absent, every thread is plain. */
  setSessionPolicy(port: SessionPolicyPort): Effect.Effect<void>;
  /** Who the thread is to the app tools, by the session policy; `plain` for an unknown thread. */
  audienceOf(threadId: ThreadId): Effect.Effect<ToolAudience>;
  /**
   * The shared MCP servers the thread's session would be given now, by the same decision a session
   * open takes; none for an unknown thread. Gram's shared MCP proxy asks it on every request.
   */
  sharedMcpServersOf(threadId: ThreadId): Effect.Effect<ReadonlyArray<SessionMcpServer>>;
  /**
   * Whether the thread's next session gets the user's browser, by its session policy now and what
   * its session can carry (`browserStatus`).
   */
  browserStatusOf(threadId: ThreadId): Effect.Effect<ThreadBrowserStatus, ThreadNotFound>;
  /**
   * What the thread's running session, if it was opened with the browser, still lacks to use it
   * (`browserNotReady`), asked of its own MCP servers. `undefined` when it has it, when no such
   * session runs, and when the agent doesn't answer in time.
   */
  browserNotReadyOf(threadId: ThreadId): Effect.Effect<string | undefined, ThreadNotFound>;
  /**
   * Sends one server-authored input per `(threadId, key)` as a turn of its own, as soon as the
   * thread can take it. It is held in memory and never
   * joins the user's queue, so it isn't in `ThreadSummary.queue`, isn't persisted, and can't be
   * edited, removed, reordered or steered. Queued user input goes first. A request whose key is
   * still waiting replaces that one, which then hears nothing. A `cold` thread is opened for it; an
   * `error` or `ended` one fails it at once, and a thread that gets there fails what is waiting.
   * Returns once the request is recorded (and sent, when the thread was idle), not on acceptance.
   */
  requestSystemDelivery(
    threadId: ThreadId,
    key: string,
    delivery: SystemDelivery,
  ): Effect.Effect<void, ThreadNotFound>;
  /** Drops a delivery that hasn't been sent; one a turn already carries still reports its outcome. */
  cancelSystemDelivery(threadId: ThreadId, key: string): Effect.Effect<void>;
  /** Registers `observer` until the scope closes. */
  observe(observer: RuntimeObserver): Effect.Effect<void, never, Scope.Scope>;
}
