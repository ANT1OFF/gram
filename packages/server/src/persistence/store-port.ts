import type { SideChatStore } from "./side-chats.ts";
import type { LedgerRead } from "./ledger-reads.ts";
import type { PrCreationStore, DefaultAttempt } from "./pr-creations.ts";
import type { StoredActor } from "../host/ownership.ts";
import type { DreamCursor } from "./dream-cursor.ts";
import {
  type ClosedThread,
  type CompletedReason,
  type DraftStash,
  type Dream,
  type DreamId,
  type DreamWatermark,
  type FeatureCard,
  type FeatureCardSummary,
  type GatewayProfile,
  type GitError,
  type GramUIMessage,
  type InvalidState,
  type KeybindingOverrides,
  type Label,
  type LabelId,
  type NotFound,
  type Palette,
  type PaletteId,
  type PendingRequest,
  type PlanItem,
  type ProfileId,
  type Project,
  type ProjectId,
  type PrWakeFired,
  type PrWatchSeen,
  type QueuedInput,
  type RequestId,
  type SeenConnector,
  type Settings,
  type SettingsPatch,
  type SettingsWrite,
  type StashId,
  type TaskChipData,
  type TaskId,
  type Thread,
  ThreadId,
  type ThreadNotFound,
  type ThreadPlan,
  type ThreadWake,
  type TurnEndReason,
  type TurnId,
  type UsageOverview,
  type UsageOverviewQuery,
  type UsageSummary,
  type WaitId,
  type WaitItem,
  type WakeConditionFired,
  type WakeConditionSeen,
  type WorkerReport,
  type WorkspaceId,
  type WorkspaceState,
} from "@gram/contracts";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { ClosedHolder } from "./private-readers.ts";
import type { WaitResolution, WaitRows } from "./wait-resolution.ts";
import type { MessageTexts, TextCursor } from "./message-texts.ts";
import type { UsageHistoryInput } from "../usage/history-reader.ts";
import type { FieldPath } from "./stored.ts";
import type {
  MergeAtStake,
  MergeDecisionUnrecorded,
  PrMergeDecision,
  StoredPrMergeDecision,
} from "./pr-merge-decisions.ts";
import type { MessageProgressStore } from "./message-progress.ts";
import type { makeMessageReceipts } from "./message-receipts.ts";
import type * as Words from "./words-sources.ts";
import type { WorkspaceTextStore } from "./workspace-texts.ts";
import type { PlacedThreads } from "./placed-threads.ts";
import type { MergeFence, PendingMerge } from "./merge-fence.ts";
import type { SummaryItems } from "./thread-list.ts";

/** One of a closed orchestrator's workers: the worker, and the feature it was spawned for. */
export const ClosedWorker = Schema.Struct({ threadId: ThreadId, feature: Schema.String });

export type ClosedWorker = typeof ClosedWorker.Type;

export interface TurnRecord {
  readonly id: TurnId;
  readonly threadId: ThreadId;
  readonly startedAt: number;
  readonly endedAt: number | undefined;
  readonly reason: TurnEndReason | undefined;
}

export interface TaskRecord {
  readonly messageId: string;
  readonly task: TaskChipData;
}

export interface WorkerReportRecord {
  readonly seq: number;
  readonly report: WorkerReport;
}

/** One turn of a conversation that moves between two Grams; its file checkpoint stays behind. */
export interface MovedTurn {
  readonly id: TurnId;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly reason?: TurnEndReason;
  readonly usage?: UsageSummary;
}

/** A thread's conversation as it moves between two Grams. */
export interface MovedHistory {
  readonly messages: ReadonlyArray<{
    readonly message: GramUIMessage;
    readonly turnId?: TurnId;
  }>;
  readonly turns: ReadonlyArray<MovedTurn>;
}

/** A thread moved here from another Gram, with its conversation, as a closed thread to reopen. */
export interface MovedThread extends MovedHistory {
  /** The closed record a reopen opens: this server's project, checkout and mode. */
  readonly thread: Thread;
  readonly closedAt: number;
  readonly plan?: ThreadPlan | undefined;
  readonly turnPlan?: ReadonlyArray<PlanItem> | undefined;
}

/** What `stageMovedWorkspace` writes. */
export interface MovedWorkspace {
  /** As it is stored here: this server's project ids, and no orchestrator in the slot. */
  readonly state: WorkspaceState;
  readonly orchestrator?: MovedThread | undefined;
  readonly featureCards: ReadonlyArray<FeatureCard>;
  readonly events: ReadonlyArray<OrchestrationEventEntry>;
  /** The encoded outbox its first digest here is built from. */
  readonly outbox: string;
}

export interface LatestWorkerReport {
  readonly report: WorkerReport;
  readonly interface?: string | undefined;
}

export interface OrchestrationEventEntry {
  readonly at: number;
  readonly kind: string;
  readonly data: unknown;
}

export interface OrchestrationEventRecord extends OrchestrationEventEntry {
  readonly seq: number;
  readonly workspaceId: WorkspaceId;
}

/** One approved settings change by chat, as `settings_propose` records it. */
export interface SettingsAuditEntry {
  /** Epoch ms it was applied. */
  readonly at: number;
  /** The thread that proposed it. */
  readonly threadId: ThreadId;
  readonly proposerRole: string;
  readonly scope: "app" | "workspace" | "project";
  readonly projectId?: ProjectId | undefined;
  readonly workspaceId?: WorkspaceId | undefined;
  /** The approval card's request. */
  readonly requestId?: string | undefined;
  /** Who answered the card; only the user can. */
  readonly approvedBy: "user";
  /** Epoch ms the card was answered. */
  readonly approvedAt: number;
  /** Each stored field written, as stored before and after; `null` is absent. */
  readonly changes: ReadonlyArray<{
    readonly key: string;
    readonly before: unknown;
    readonly after: unknown;
  }>;
  /** The rows the card showed the user. */
  readonly shown: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly before: string | null;
    readonly after: string | null;
  }>;
  readonly reason?: string | undefined;
}

export interface SettingsAuditRecord extends SettingsAuditEntry {
  readonly seq: number;
}

export interface FeedRevision {
  readonly rev: number;
  readonly resetRev: number;
}

/** Where one stored message sits, without its text: what a dream's watermark is judged by. */
export interface MessageMark {
  readonly seq: number;
  readonly id: string;
  /** The feed revision it was last written at; 0 for a closed thread's kept copy, which has none. */
  readonly rev: number;
  /**
   * `metadata.createdAt`, or else when its turn ended (or began, while it runs): a reply stored
   * before the runtime dated replies carries no time of its own. `undefined` when neither says.
   */
  readonly at: number | undefined;
  /** Whether it belongs to a turn that hasn't ended. */
  readonly open: boolean;
}

/** A stored message with its seq. */
export interface SeqMessage {
  readonly seq: number;
  readonly message: GramUIMessage;
}

/** A message with what its row says of it: its place in the thread, revision, role and turn. */
export interface StoredMessage extends SeqMessage {
  readonly rev: number;
  readonly role: string;
  readonly turnId?: string;
}

/** Every open thread with what is stored beside it that a start acts on. */
export interface LoadedThreads {
  readonly threads: ReadonlyArray<Thread>;
  readonly queued: ReadonlySet<ThreadId>;
}

/** Which of a thread's stored messages to read: one, or a page of them in order. */
export type StoredMessageSelect =
  | { readonly messageId: string }
  | {
      readonly afterSeq: number;
      readonly limit: number;
      /** Only messages stored in at least this many bytes. */
      readonly leastBytes?: number;
    };

/** Which page of a thread's user messages `userMessagePage` reads. */
export interface UserMessagePage {
  readonly from: "newest" | "oldest";
  readonly limit: number;
  /** The `next` of the page before; the first page leaves it out. */
  readonly after?: number | undefined;
}

/** One page of a thread's user messages, in the order read. */
export interface UserMessagesRead {
  readonly messages: ReadonlyArray<SeqMessage>;
  /** Where the next page starts; `undefined` when this one reached the end. */
  readonly next: number | undefined;
}

/** What `findUserMessages` looks for. */
export interface UserMessageQuery {
  /** Which end it reads from. */
  readonly from: "newest" | "oldest";
  /** How many it wants; it stops reading once it has them. */
  readonly count: number;
  /** Which count, called in reading order; every message when left out. */
  readonly keep?: ((message: GramUIMessage) => boolean) | undefined;
  /** Where to stop short of `count`, called in reading order: that message and the rest are left. */
  readonly until?: ((message: GramUIMessage) => boolean) | undefined;
}

/** One thing a signed-in person did (`actor_events`). */
export interface ActorEventEntry {
  readonly at: number;
  readonly actor: {
    readonly id: string;
    readonly name: string;
    readonly role: string;
  };
  /** The call that did it, by its RPC tag (`thread.send`, `settings.set`). */
  readonly action: string;
  readonly threadId?: string | undefined;
  readonly workspaceId?: string | undefined;
  /** What else identifies it: ids and names of what changed, never what was typed. */
  readonly data: Readonly<Record<string, unknown>>;
}

export interface ActorEventRecord extends ActorEventEntry {
  readonly seq: number;
}

/** A thread's plan and the agent's latest todo list, as `thread_plans` keeps them. */
export interface ThreadPlanRecord {
  readonly plan: ThreadPlan | undefined;
  readonly turnPlan: ReadonlyArray<PlanItem> | undefined;
}

/** Authority facts read in the same transaction as a guarded thread edit. */
export interface ThreadUpdateContext {
  readonly caller: Thread | undefined;
  readonly workspace: WorkspaceState | undefined;
  readonly settings: Settings;
  /**
   * Whether another unparked thread binds the PR `updateThread`'s `claimScan` named, read in the
   * write's own transaction; absent when no `claimScan` was asked. The autonomy arm reads it to
   * refuse an autonomous intent when a sibling's `pr_bind` committed since its ownership check.
   */
  readonly prClaimedByOther?: boolean;
  /** Whether another unparked thread has that PR's merge armed, main or followed; with it. */
  readonly prArmedByOther?: boolean;
}

/** Trusted server plan; mutation revalidates its stored target and checkout. */
export interface HistoryRewind {
  readonly messageId: string;
  readonly role: GramUIMessage["role"];
  readonly turnId: TurnId | undefined;
  readonly cwd: string;
  readonly resumeAt: string | undefined;
  /** Whether `messageId` goes too; absent, a person's message does and any other stays. */
  readonly inclusive?: boolean;
  /**
   * The mark that ends what is kept, where the agent goes on in a new session that is told the
   * turns before it rather than in the one it had.
   */
  readonly retold?: GramUIMessage;
  /** What waits to be sent goes too: the queue, and the wait for a limit that would go on with it. */
  readonly dropsWaiting?: boolean;
}

/** What a new branch holds from its first moment: its messages, and the input it starts with. */
export interface BranchContents {
  readonly from: ThreadId;
  readonly messages: ReadonlyArray<GramUIMessage>;
  readonly queued: ReadonlyArray<StoredQueuedInput>;
}

/**
 * A queued input as the store keeps it: with who it was written for (`host/ownership.ts`), which
 * stays on the server; clients see the `QueuedInput` alone. Absent in rows written before.
 */
export type StoredQueuedInput = QueuedInput & { readonly actor?: StoredActor };

/**
 * What Gram keeps of its threads, workspaces and settings, behind operations the size of a send, a
 * save or a turn's end. Nothing here says how it is stored: `thread-store.ts` keeps it in SQLite,
 * and `server-records.ts` is the port for what the other modules keep.
 */
export interface ThreadStoreShape
  extends
    MessageProgressStore,
    PrCreationStore,
    SideChatStore,
    Words.WordsSourceStore,
    WorkspaceTextStore {
  readonly messageReceipt: ReturnType<typeof makeMessageReceipts>;
  usageOverview(
    query: UsageOverviewQuery,
    history?: UsageHistoryInput,
  ): Effect.Effect<UsageOverview, InvalidState>;
  ensureProject(input: { root: string; name: string; repoRoot?: string }): Effect.Effect<Project>;
  /** `ensureProject`, saying whether this call inserted the row: one transaction decides both. */
  /** Records the identity of the folder's `origin` as it is now (`Project.originIdentity`). */
  registerProject(input: {
    root: string;
    name: string;
    repoRoot?: string;
  }): Effect.Effect<{ readonly project: Project; readonly created: boolean }>;
  listProjects: Effect.Effect<ReadonlyArray<Project>>;
  updateProjectLocalCheckAudited(
    id: ProjectId,
    writes: ReadonlyArray<SettingsWrite>,
    audit: SettingsAuditEntry,
    expectedRevision: string,
  ): Effect.Effect<{ readonly auditSeq: number } | undefined>;
  setProjectBookmarked(id: ProjectId, bookmarked: boolean): Effect.Effect<Project, NotFound>;
  /** Records the user's answer about the project's own agent settings and scripts. */
  setProjectFolderTrust(id: ProjectId, trusted: boolean): Effect.Effect<Project, NotFound>;
  /** Removes a project from the recents; refused while any thread belongs to it. */
  forgetProject(id: ProjectId): Effect.Effect<void, NotFound | InvalidState>;

  /**
   * Stores a new thread; returns it as stamped, which is the one to publish. One that would claim a
   * PR another thread's launch has reserved is stored archived until it settles
   * (`holdForReservations`).
   */
  insertThread(thread: Thread): Effect.Effect<Thread>;
  /** `insertThread` with all the branch holds, in one transaction: it is there whole or not at all. */
  insertBranch(thread: Thread, contents: BranchContents): Effect.Effect<Thread>;
  /**
   * Sets who else may read each of `ids`, open or closed, beside its person (`Thread.readers`):
   * the embedding host's change, the only write that changes them. Empty clears them. A thread
   * that isn't there, or has no `readableBy`, is left as it is; the answer is the ids changed.
   */
  setThreadReaders(
    ids: ReadonlyArray<ThreadId>,
    readers: ReadonlyArray<string>,
  ): Effect.Effect<ReadonlyArray<ThreadId>>;
  getThread(id: ThreadId): Effect.Effect<Thread, ThreadNotFound>;
  /** Read-only authority snapshot from one transaction, for the final check after provider I/O. */
  getThreadWithAuthority(
    id: ThreadId,
    callerId: ThreadId,
  ): Effect.Effect<
    { readonly thread: Thread; readonly context: ThreadUpdateContext },
    ThreadNotFound
  >;
  armDefault(
    id: ThreadId,
    pr: PendingMerge["pr"],
    eligible: DefaultAttempt | ((owner: Thread, context: ThreadUpdateContext) => boolean),
  ): Effect.Effect<Thread | undefined, MergeDecisionUnrecorded>;
  listMergeFences: Effect.Effect<ReadonlyArray<MergeFence>>;
  putMergeFence(fence: MergeFence, landed?: PendingMerge["pr"]): Effect.Effect<void>;
  /**
   * Writes the launch-reservation `fence` only while no thread other than `excluding` binds `pr`,
   * scanned in the same transaction; `false` (nothing written) when one does. Closes the bind race
   * at the launch fence: a competing `pr_bind` committed since the launch's last conflict scan is
   * seen here, where a separate final scan would still race the commit. `stale` (nothing written)
   * when the merge record says the launch may never go (`launchStillAllowed`), decided before any
   * contention, so a stale launch never reads as one to retry.
   */
  reserveMergeFence(
    fence: MergeFence,
    pr: { readonly repo: string; readonly number: number },
    excluding: ThreadId,
    authorized?: (thread: Thread | undefined, context: ThreadUpdateContext | undefined) => boolean,
    authorityCaller?: ThreadId,
  ): Effect.Effect<boolean | "stale">;
  /** Re-check authority and exact pending attempt atomically with its FULL commit. */
  reconcileMergeFence(
    fence: MergeFence,
    expected: PendingMerge,
    caller: ThreadId,
    authorized: (thread: Thread | undefined, context: ThreadUpdateContext | undefined) => boolean,
  ): Effect.Effect<boolean>;
  listThreads: Effect.Effect<ReadonlyArray<Thread>>;
  /**
   * What a start goes over, read in one snapshot: every thread, those with a message queued, and
   * the cards open on each thread that has any. Costs the same few statements however many threads
   * there are.
   */
  readonly loadThreads: Effect.Effect<LoadedThreads>;
  /** The cards open on each thread that has any, oldest first. */
  readonly openRequests: Effect.Effect<ReadonlyMap<ThreadId, ReadonlyArray<PendingRequest>>>;
  /** When each open card of a thread was first raised, which a restart doesn't change. */
  readonly requestsRaisedAt: (threadId: ThreadId) => Effect.Effect<ReadonlyMap<RequestId, number>>;
  /** Stored queues and waits for the snapshot. */
  readonly summaryItems: Effect.Effect<ReadonlyMap<string, SummaryItems>>;
  /**
   * Every thread as a claim check reads them, failing closed: the rows that decode, and the ids of
   * unparked rows that don't (`unknown`), which a conflict check must count as a claim. Parked rows
   * that don't decode are `unknownParked`, for a check that archived threads count for too.
   */
  listThreadsForClaims: Effect.Effect<{
    readonly threads: ReadonlyArray<Thread>;
    readonly unknown: ReadonlyArray<ThreadId>;
    readonly unknownParked: ReadonlyArray<ThreadId>;
  }>;
  /** Every thread kept here, read at one moment: of the closed ones, those closed since then. */
  placedThreads(closedSince?: number): Effect.Effect<PlacedThreads>;
  updateThread(
    id: ThreadId,
    f: (thread: Thread, context?: ThreadUpdateContext) => Thread,
    authorityCaller?: ThreadId,
    claimScan?: { readonly pr: { readonly repo: string; readonly number: number } },
  ): Effect.Effect<Thread, ThreadNotFound>;
  /**
   * `updateThread` that also records a merge decision (`pr_merge_decisions`) in the same durable
   * transaction. `decision` is asked with the thread as it will be written, after normalizing and
   * the store's own guards, so it sees what the edit actually did; `undefined` (a refusal, or an
   * edit the guards undid) records nothing. Nothing commits when the write fails.
   */
  updateThreadDeciding(
    id: ThreadId,
    f: (thread: Thread, context?: ThreadUpdateContext) => Thread,
    decision: (written: Thread) => PrMergeDecision | undefined,
    authorityCaller?: ThreadId,
    claimScan?: { readonly pr: { readonly repo: string; readonly number: number } },
  ): Effect.Effect<Thread, ThreadNotFound | MergeDecisionUnrecorded>;
  /**
   * Records a merge decision with no thread edit, durably (`pr_merge_decisions`). A stop or decline
   * on a default arm revokes it in the same transaction (`decideRevoking`).
   */
  recordPrMergeDecision(decision: PrMergeDecision): Effect.Effect<void, MergeDecisionUnrecorded>;
  /**
   * Reserves a merge card's pull request before it is shown, durably, revoking a default armed on
   * it (`reserveRevoking`).
   */
  reserveMergeRequest(
    requestId: string,
    threadId: ThreadId,
    stake: MergeAtStake,
  ): Effect.Effect<void, MergeDecisionUnrecorded>;
  /**
   * Ends an open merge card with `decision`, durably and together (`resolveMergeRequest`): `false`,
   * with nothing written, when the card was no longer open.
   */
  resolveMergeRequest(
    threadId: ThreadId,
    requestId: RequestId,
    decision: PrMergeDecision,
  ): Effect.Effect<boolean, MergeDecisionUnrecorded>;
  /**
   * Ends an exchange with the embedding app's hook reserved as `exchangeId`, with how it ended
   * when that decided anything, durably and together (`endMergeExchange`).
   */
  endMergeExchange(
    threadId: ThreadId,
    exchangeId: string,
    decision: PrMergeDecision | undefined,
  ): Effect.Effect<boolean, MergeDecisionUnrecorded>;
  /**
   * Releases card `requestId`'s reservation when the card itself never made it into the store
   * (`releaseUnshownRequest`), leaving its uncertain decision.
   */
  releaseUnshownRequest(
    threadId: ThreadId,
    requestId: string,
  ): Effect.Effect<void, MergeDecisionUnrecorded>;
  /** Claims a freeze's restoring of `pr`'s auto-merge, durably (`claimRestoration`). */
  claimRestoration(pr: {
    readonly repo: string;
    readonly number: number;
  }): Effect.Effect<string | undefined, MergeDecisionUnrecorded>;
  /** The merge decision recorded on `pr`, if any. */
  prMergeDecision(pr: {
    readonly repo: string;
    readonly number: number;
  }): Effect.Effect<StoredPrMergeDecision | undefined>;
  /** Sets `completedAt` with its reason, or clears both. */
  setCompletion(
    id: ThreadId,
    completion: { at: number; reason: CompletedReason } | undefined,
  ): Effect.Effect<Thread, ThreadNotFound>;
  /**
   * Edits a thread's completion (`completedAt`, `completedReason`, `settledMerge`) as the
   * transaction reads it, keeping the `completed_reason` column in step. `f` returns the thread to
   * write, or `undefined` to leave it be, which `changed: false` reports.
   */
  updateCompletion(
    id: ThreadId,
    f: (thread: Thread) => Thread | undefined,
  ): Effect.Effect<{ readonly thread: Thread; readonly changed: boolean }, ThreadNotFound>;
  getCompletedReason(id: ThreadId): Effect.Effect<CompletedReason | undefined>;

  listQueue(threadId: ThreadId): Effect.Effect<ReadonlyArray<StoredQueuedInput>>;
  /** Replaces the thread's persisted queue, in order. */
  putQueue(threadId: ThreadId, queue: ReadonlyArray<StoredQueuedInput>): Effect.Effect<void>;
  /**
   * Deletes a thread with everything it owns, conversation included. An orchestrator's workspace
   * slot is emptied and its workers lose `spawnedBy` (they keep `workspaceId`); a worker's reports
   * go with it.
   */
  removeThread(id: ThreadId): Effect.Effect<void>;
  /**
   * Deletes a thread like `removeThread` and puts it on the closed list as of `closedAt`, with a copy
   * of its messages and turns for ⌘⇧T, in one transaction. The queue, requests and tasks don't
   * survive, nor does what `removeThread` undoes of its orchestration. Without a live row it does
   * nothing, so a second close can't empty the conversation the first one kept.
   */
  closeThread(id: ThreadId, closedAt: number): Effect.Effect<void>;
  /**
   * Puts back the messages and turns `closeThread` kept, once the thread row is in again. The
   * reports it filed as a worker stayed where they were, so they are its own again too.
   */
  restoreClosedHistory(id: ThreadId): Effect.Effect<void>;
  /**
   * The workers a closed orchestrator had when it closed, whose `spawnedBy` the close cut; empty
   * for any other thread, or once it left the closed list.
   */
  closedWorkers(id: ThreadId): Effect.Effect<ReadonlyArray<ClosedWorker>>;

  /** The last closed threads, newest first, at most `CLOSED_THREADS_LIMIT`. */
  listClosed: Effect.Effect<ReadonlyArray<ClosedThread>>;
  /**
   * Keeps `thread` as it was when closed, with the workers it had (`closedWorkers`) when given.
   * The oldest past the limit are dropped with the conversations `closeThread` kept for them.
   */
  rememberClosed(
    thread: Thread,
    closedAt: number,
    workers?: ReadonlyArray<ClosedWorker>,
  ): Effect.Effect<void>;
  forgetClosed(threadId: ThreadId): Effect.Effect<void>;
  /** Deletes what `closeThread` kept of a thread, conversation included. A live thread keeps its own. */
  eraseClosed(threadId: ThreadId): Effect.Effect<void>;
  /** Where a workspace's last closed orchestrator ran (`private-readers.ts` `holderMachinesIn`). */
  closedHolderOf(workspaceId: WorkspaceId): Effect.Effect<ClosedHolder>;
  /**
   * Takes the newest closed thread that reads off the list, with `closedWorkers`, in one
   * transaction, so two reopens at once take two entries, never the same one twice.
   */
  takeNewestClosed: Effect.Effect<
    { readonly closed: ClosedThread; readonly workers: ReadonlyArray<ClosedWorker> } | undefined
  >;
  /** `takeNewestClosed` of one thread by its id; `undefined` when it isn't on the list or can't be read. */
  takeClosed(
    threadId: ThreadId,
  ): Effect.Effect<
    { readonly closed: ClosedThread; readonly workers: ReadonlyArray<ClosedWorker> } | undefined
  >;

  listMessages(threadId: ThreadId): Effect.Effect<ReadonlyArray<GramUIMessage>>;
  /**
   * Up to `limit` of the thread's user messages from its newest or its oldest, past `after` (the
   * `next` of the page before), with their seqs, in the order read. None of the replies between
   * them is read. `next` is `undefined` once nothing is left; `findUserMessages` walks the pages.
   */
  userMessagePage(threadId: ThreadId, page: UserMessagePage): Effect.Effect<UserMessagesRead>;
  /**
   * The thread's messages whose stored form holds any of `needles`, in order; only those messages
   * are decoded, and with `role` only those in it are read. For checking that a path, or a text Gram
   * sent, is in the conversation.
   */
  messagesWith(
    threadId: ThreadId,
    needles: ReadonlyArray<string>,
    role?: "user",
  ): Effect.Effect<ReadonlyArray<GramUIMessage>>;
  /**
   * The thread's messages with a part of one of `types`, in order; only those messages are read and
   * decoded. A reply that is streaming now can be missing its newest parts for up to a minute (see
   * `message_parts` in migration 0006), so callers add the open replies themselves.
   */
  messagesWithParts(
    threadId: ThreadId,
    types: ReadonlyArray<GramUIMessage["parts"][number]["type"]>,
  ): Effect.Effect<ReadonlyArray<GramUIMessage>>;
  /** The thread's first `count` messages, in order, reading none after them. */
  firstMessages(threadId: ThreadId, count: number): Effect.Effect<ReadonlyArray<GramUIMessage>>;
  /** The thread's last `count` messages, in order, reading none before them. */
  lastMessages(threadId: ThreadId, count: number): Effect.Effect<ReadonlyArray<GramUIMessage>>;
  /** Every message stored for one turn, its input and its whole reply, in order. */
  turnMessages(threadId: ThreadId, turnId: TurnId): Effect.Effect<ReadonlyArray<GramUIMessage>>;
  /** How many messages the thread has, reading none of them. */
  messageCount(threadId: ThreadId): Effect.Effect<number>;
  /** Whether the thread has a message, or one in `role`, reading and decoding none of them. */
  hasMessages(threadId: ThreadId, role?: GramUIMessage["role"]): Effect.Effect<boolean>;
  /** `messageTextsAfter`: what the messages changed after `after` say, in the order they changed. */
  messageTextsAfter(
    threadId: ThreadId,
    after: TextCursor,
    limit: number,
  ): Effect.Effect<ReadonlyArray<MessageTexts>>;
  /** The conversation `closeThread` kept for a closed thread; empty once it left the closed list. */
  listClosedMessages(threadId: ThreadId): Effect.Effect<ReadonlyArray<GramUIMessage>>;
  /**
   * Every message of a thread as a mark, in seq order, decoding no text. `closed` reads the copy
   * `closeThread` kept instead.
   */
  messageMarks(threadId: ThreadId, closed?: boolean): Effect.Effect<ReadonlyArray<MessageMark>>;
  /** A thread's messages from `fromSeq` on, in seq order, without those that don't decode. */
  listMessagesFrom(
    threadId: ThreadId,
    fromSeq: number,
    closed?: boolean,
  ): Effect.Effect<ReadonlyArray<SeqMessage>>;
  getMessage(threadId: ThreadId, messageId: string): Effect.Effect<GramUIMessage | undefined>;
  /**
   * The thread's stored messages with their rows' own columns, in thread order: the one
   * `messageId` names, or else up to `limit` of those after place `afterSeq`.
   */
  storedMessages(
    threadId: ThreadId,
    select: StoredMessageSelect,
  ): Effect.Effect<ReadonlyArray<StoredMessage>>;
  getMessageTurn(
    threadId: ThreadId,
    messageId: string,
  ): Effect.Effect<
    { readonly role: GramUIMessage["role"]; readonly turnId: TurnId | undefined } | undefined
  >;
  /**
   * Who typed the thread's latest message a person typed (`metadata.sentBy`): `undefined` where
   * nobody was signed in to say, or no person has written in the thread.
   */
  lastSender(threadId: ThreadId): Effect.Effect<string | undefined>;
  /** The message stored just before `messageId`, if any. */
  previousMessage(threadId: ThreadId, messageId: string): Effect.Effect<GramUIMessage | undefined>;
  /** One transaction: admission, history truncation, session reset and final provenance check.
   * The optional trusted checkpoint effect runs after admission, before SQL commit. */
  rewindThread(
    threadId: ThreadId,
    plan: HistoryRewind,
    restoreFiles?: Effect.Effect<void, GitError>,
  ): Effect.Effect<Thread, ThreadNotFound | InvalidState | GitError>;
  /** Deletes `messageId` and every message after it; returns how many went. */
  truncateMessagesFrom(threadId: ThreadId, messageId: string): Effect.Effect<number>;
  /** Deletes every message after `messageId`; returns how many went. */
  truncateMessagesAfter(threadId: ThreadId, messageId: string): Effect.Effect<number>;
  /** Deletes the one message, resetting the thread's feed; whether there was one. */
  deleteMessage(threadId: ThreadId, messageId: string): Effect.Effect<boolean>;
  /**
   * Deletes every message that shares an id with a queued item, which a send whose agent never got
   * it leaves, and resets those threads' feeds; returns how many went.
   */
  deleteQueuedMessages(): Effect.Effect<number>;
  /**
   * Inserts a message at the end of the thread, or replaces it in place. Returns the thread's feed
   * revision the write took. A message that is still being written goes through `openMessage`.
   */
  upsertMessage(threadId: ThreadId, message: GramUIMessage, turnId?: TurnId): Effect.Effect<number>;
  /** `undefined` when there's no such thread. */
  feedRevision(threadId: ThreadId): Effect.Effect<FeedRevision | undefined>;
  /**
   * The messages written after feed revision `afterRev`, in thread order and from `fromId` on when
   * it's given, or `undefined` when there are more than `limit` of them or `fromId` isn't stored.
   */
  messagesSince(
    threadId: ThreadId,
    afterRev: number,
    limit: number,
    fromId?: string,
  ): Effect.Effect<ReadonlyArray<GramUIMessage> | undefined>;
  /**
   * The messages before `beforeId` (the newest without it), from the `turns`th user message back
   * on, and whether there are older ones. Empty when `beforeId` isn't stored.
   */
  recentMessages(
    threadId: ThreadId,
    turns: number,
    beforeId?: string,
  ): Effect.Effect<{
    readonly messages: ReadonlyArray<GramUIMessage>;
    readonly earlier: boolean;
  }>;
  /**
   * Copies `from`'s messages up to and including `upToMessageId` into `to` under new ids, keeping
   * their metadata. The copies aren't linked to `from`'s turns. Returns the copies.
   */
  copyMessages(
    from: ThreadId,
    to: ThreadId,
    upToMessageId: string,
  ): Effect.Effect<ReadonlyArray<GramUIMessage>>;

  startTurn(threadId: ThreadId, turnId: TurnId, startedAt: number): Effect.Effect<void>;
  endTurn(
    turnId: TurnId,
    end: { endedAt: number; reason: TurnEndReason; usage?: UsageSummary },
  ): Effect.Effect<void>;
  listTurns(threadId: ThreadId): Effect.Effect<ReadonlyArray<TurnRecord>>;
  /**
   * A live thread's conversation as stored, for a move to another Gram: its messages in order, each
   * with the turn it was written in, and its turns with what each used.
   */
  exportHistory(threadId: ThreadId): Effect.Effect<MovedHistory>;
  /**
   * Ends every turn still open as `interrupted` at `endedAt` (or its start, if later) and returns
   * them. Only for boot, when no agent process is left to own one, but those of the threads in
   * `except`, whose agent a host kept running after Gram quit still runs.
   */
  closeOpenTurns(
    endedAt: number,
    except?: ReadonlySet<ThreadId>,
  ): Effect.Effect<ReadonlyArray<TurnRecord>>;
  ledgerReads(ids: ReadonlyArray<ThreadId>): Effect.Effect<ReadonlyMap<ThreadId, LedgerRead>>;
  /** The usage of the latest ended turn that reported any; `undefined` without one. */
  lastTurnUsage(threadId: ThreadId): Effect.Effect<UsageSummary | undefined>;
  /**
   * The turn opened last, ended or not; `undefined` without one. By insertion, not `started_at`:
   * the wall clock can move back between two turns.
   */
  lastTurn(threadId: ThreadId): Effect.Effect<TurnRecord | undefined>;

  putRequest(threadId: ThreadId, request: PendingRequest, createdAt: number): Effect.Effect<void>;
  /** True when a row was removed. */
  removeRequest(threadId: ThreadId, requestId: RequestId): Effect.Effect<boolean>;
  listRequests(threadId: ThreadId): Effect.Effect<ReadonlyArray<PendingRequest>>;
  clearRequests(threadId?: ThreadId): Effect.Effect<void>;

  /** The thread's plan and todo list; both absent for a thread that has neither. */
  getPlan(threadId: ThreadId): Effect.Effect<ThreadPlanRecord>;
  /**
   * Rewrites the thread's plan record in one transaction and answers the new one; `f` answering
   * the same record writes nothing.
   */
  updatePlan(
    threadId: ThreadId,
    f: (record: ThreadPlanRecord) => ThreadPlanRecord,
  ): Effect.Effect<ThreadPlanRecord>;

  /** Every plain thread's pending wakes, soonest first. */
  listThreadWakes: Effect.Effect<ReadonlyArray<ThreadWake>>;
  /** Stores `wake` unless its thread has `max` pending already; answers whether it did. */
  addThreadWake(wake: ThreadWake, max: number): Effect.Effect<boolean>;
  /**
   * Keeps what a pending wake on a PR last saw of it, or the first event that fired it; nothing
   * for a wake that is gone or on no PR.
   */
  updateThreadWakePr(
    id: string,
    change: { readonly seen?: PrWatchSeen; readonly fired?: PrWakeFired },
  ): Effect.Effect<void>;
  /**
   * Keeps what a pending wake's condition last saw, or the look that found it met; answers whether
   * it did, which it doesn't for a wake that is gone, on no condition, or found met already.
   */
  updateThreadWakeCondition(
    id: string,
    change: { readonly seen?: WakeConditionSeen; readonly fired?: WakeConditionFired },
  ): Effect.Effect<boolean>;
  /** Removes the thread's wake `id`, or with no `id` all of them, and answers those removed. */
  removeThreadWakes(
    threadId: ThreadId,
    id: string | undefined,
  ): Effect.Effect<ReadonlyArray<ThreadWake>>;

  putTask(threadId: ThreadId, messageId: string, task: TaskChipData): Effect.Effect<void>;
  getTask(threadId: ThreadId, taskId: TaskId): Effect.Effect<TaskRecord, NotFound>;

  /**
   * The thread's Waiting on you items, oldest first: the open ones, or with `all` the resolved ones
   * kept too, or with `deleted` only those deleted (`WaitItem.deletedAt`), which neither of the
   * others answers. A row that doesn't decode is left out.
   */
  listWaits(threadId: ThreadId, which?: WaitRows): Effect.Effect<ReadonlyArray<WaitItem>>;
  /** The thread's items resolved at or after `since` (epoch ms), oldest first, deleted ones aside. */
  listResolvedWaits(threadId: ThreadId, since: number): Effect.Effect<ReadonlyArray<WaitItem>>;
  getWait(threadId: ThreadId, id: WaitId): Effect.Effect<WaitItem, NotFound>;
  /**
   * Adds an item, or replaces the one with its id. `toldAt` is when the agent learned of it as it
   * now is, the agent having written it; absent, the agent hasn't, and it is news (`listWaitNews`).
   */
  putWait(threadId: ThreadId, item: WaitItem, toldAt?: number): Effect.Effect<void>;
  /** Replaces an item as stored, leaving when the agent last heard of it as it was. */
  replaceWait(threadId: ThreadId, item: WaitItem): Effect.Effect<void>;
  /** Every thread with an item that still waits on the user. */
  readonly threadsWithWaits: Effect.Effect<ReadonlyArray<ThreadId>>;
  /**
   * Resolves an item as `resolution` says, or with `undefined` reopens it, in one transaction, and
   * answers it as it then is. An item already resolved keeps its first resolution. The agent's own
   * resolution is no news to it, nor is reopening an item before it heard the item was done.
   */
  resolveWait(
    threadId: ThreadId,
    id: WaitId,
    resolution: WaitResolution | undefined,
  ): Effect.Effect<WaitItem, NotFound>;
  /**
   * The thread's items whose state the agent hasn't heard, oldest first: added by the user, resolved
   * by someone else since it last heard, or reopened after it heard they were done.
   */
  listWaitNews(threadId: ThreadId): Effect.Effect<ReadonlyArray<WaitItem>>;
  /**
   * Records that the agent heard of `items` at `at`, each as given. One resolved or reopened since
   * it was read is news again: what the agent heard of it is no longer so. One changed otherwise
   * (`revision`) stays as it is: news, unless the agent made the change.
   */
  markWaitsTold(
    threadId: ThreadId,
    items: ReadonlyArray<WaitItem>,
    at: number,
  ): Effect.Effect<void>;
  /**
   * The items whose thread is owed news of the user's Done or Dismiss (`resolvedWait`'s `wakeAt`),
   * one thread's or every thread's, each with when that is due. Hearing of an item, reopening it or
   * `clearWaitWakes` ends what it owes.
   */
  listWaitWakes(
    threadId?: ThreadId,
  ): Effect.Effect<
    ReadonlyArray<{ readonly threadId: ThreadId; readonly id: WaitId; readonly at: number }>
  >;
  /**
   * Ends what `ids` owe their thread: a message carries their news, or nothing is to wake it.
   * Answers the ids that owed a wake until now.
   */
  clearWaitWakes(
    threadId: ThreadId,
    ids: ReadonlyArray<WaitId>,
  ): Effect.Effect<ReadonlyArray<WaitId>>;
  /**
   * Puts back, due at `at`, the wakes `clearWaitWakes` ended for `items` when the message carrying
   * their news didn't reach the agent: each still as it was then (`resolvedAt`) and still unheard.
   */
  restoreWaitWakes(
    threadId: ThreadId,
    items: ReadonlyArray<WaitItem>,
    at: number,
  ): Effect.Effect<void>;
  /**
   * Records that someone stopped the thread's turn `turnId` (`ThreadRuntimes.interrupt`'s `by`):
   * until a later turn starts, nothing wakes it unprompted. Kept across a restart.
   */
  putWakeStop(threadId: ThreadId, turnId: TurnId): Effect.Effect<void>;
  /** The turn `putWakeStop` last recorded for the thread, if any. */
  wakeStopOf(threadId: ThreadId): Effect.Effect<TurnId | undefined>;

  getSettings: Effect.Effect<Settings>;
  putSettings(settings: Settings): Effect.Effect<void>;
  /**
   * Read-modify-write in one transaction; returns the stored settings. `touched` names the paths
   * `f` sets or clears, so a part the read couldn't decode is replaced only when `f` set it.
   */
  updateSettings(
    f: (settings: Settings) => Settings,
    touched?: ReadonlyArray<FieldPath>,
  ): Effect.Effect<Settings>;

  /**
   * The claude.ai connectors Claude threads last reported (`connectors/claude-ai-seen.ts`). An
   * entry this build can't read is left out, and dropped by the next write: it is only a cache of
   * what a thread said, which the next report puts back.
   */
  getSeenConnectors: Effect.Effect<ReadonlyArray<SeenConnector>>;
  /**
   * The settings an embedding deployment supplies (`settings/supplied.ts`), kept beside the
   * settings under their own key. While the hosted features are on they are applied over every
   * read and every write of the settings, so nothing inside can change what they set.
   */
  getSuppliedSettings: Effect.Effect<SettingsPatch | undefined>;
  /** Replaces what is supplied, `undefined` for nothing; answers the settings as they now read. */
  putSuppliedSettings(patch: SettingsPatch | undefined): Effect.Effect<Settings>;
  /**
   * The settings as `person` reads them: the shared settings, their own view laid over them
   * (`PERSONAL_SETTINGS` and `VIEW_SETTINGS`, kept per person in `person_settings`), and what is
   * supplied over both. One of `PERSONAL_SETTINGS` is never read from the shared row; one of
   * `VIEW_SETTINGS` is, until the person has a row of their own.
   */
  getSettingsFor(person: string): Effect.Effect<Settings>;
  /**
   * Writes the settings of their own that `patch` names for `person`, and nothing else of it;
   * answers the settings as that person now reads them. `null` clears one; of `VIEW_SETTINGS` it
   * is kept, so that person has the app's default whatever the shared value is.
   */
  putPersonSettings(person: string, patch: SettingsPatch): Effect.Effect<Settings>;
  /**
   * The keyboard shortcuts `person` saved for themselves, kept in `person_settings`; `undefined`
   * until they save any, which leaves them the server's `keybindings.json`.
   */
  getPersonKeybindings(person: string): Effect.Effect<KeybindingOverrides | undefined>;
  /** Replaces the shortcuts of their own `person` keeps; `{}` keeps none changed. */
  putPersonKeybindings(person: string, bindings: KeybindingOverrides): Effect.Effect<void>;
  /** Read-modify-write in one transaction; `f` answering `undefined` writes nothing. */
  updateSeenConnectors(
    f: (seen: ReadonlyArray<SeenConnector>) => ReadonlyArray<SeenConnector> | undefined,
  ): Effect.Effect<void>;

  listLabels: Effect.Effect<ReadonlyArray<Label>>;
  upsertLabel(label: Label): Effect.Effect<void>;
  removeLabel(id: LabelId): Effect.Effect<void, NotFound>;

  listPalettes: Effect.Effect<ReadonlyArray<Palette>>;
  upsertPalette(palette: Palette): Effect.Effect<void>;
  removePalette(id: PaletteId): Effect.Effect<void, NotFound>;

  listProfiles: Effect.Effect<ReadonlyArray<GatewayProfile>>;
  upsertProfile(profile: GatewayProfile): Effect.Effect<void>;
  removeProfile(id: ProfileId): Effect.Effect<void, NotFound>;

  /** Every workspace, oldest first. */
  listWorkspaces: Effect.Effect<ReadonlyArray<WorkspaceState>>;
  getWorkspace(id: WorkspaceId): Effect.Effect<WorkspaceState, NotFound>;
  /**
   * Inserts or replaces a workspace whole, slot included. To change one that may be claimed or
   * released meanwhile, use {@link ThreadStoreShape.updateWorkspace}.
   */
  putWorkspace(state: WorkspaceState): Effect.Effect<void>;
  /** Read-modify-write in one transaction; `f` must keep the workspace's id. */
  updateWorkspace(
    id: WorkspaceId,
    f: (state: WorkspaceState) => WorkspaceState,
  ): Effect.Effect<WorkspaceState, NotFound>;
  /**
   * Deletes a workspace with its reports, outbox, dreams and audit; refused while a thread that
   * still exists holds its slot, or is one of its dreams' threads.
   */
  removeWorkspace(id: WorkspaceId): Effect.Effect<void, NotFound | InvalidState>;
  /**
   * A workspace moved here from another Gram, written in one transaction or not at all: its row
   * with nobody holding the slot, its feature cards, audit and outbox, and its orchestrator as a
   * closed thread with its conversation, for a reopen to open. `InvalidState` when the workspace,
   * the thread or one of its turns is already here: nothing of this server's is ever replaced.
   */
  stageMovedWorkspace(moved: MovedWorkspace): Effect.Effect<void, InvalidState>;
  /**
   * One thread moved here from another Gram (`thread.transfer.import`), written in one
   * transaction or not at all, as a closed thread with its conversation for a reopen to open.
   * `InvalidState` when the thread or one of its turns is already here.
   */
  stageMovedThread(moved: MovedThread): Effect.Effect<void, InvalidState>;
  /**
   * A thread coming back here (`thread.transfer.import` of a thread that moved from here): it takes
   * the place of its read-only copy, which must be on the closed list, in one transaction or not
   * at all. The copy's messages and turns the bundle no longer carries stay, ahead of the bundle's,
   * so nothing the copy held is lost. `InvalidState` when the copy isn't there, the thread is open
   * here, or one of the bundle's turns is another thread's.
   */
  returnMovedThread(moved: MovedThread): Effect.Effect<void, InvalidState>;
  /** Why `stageMovedThread` would refuse these ids, read without writing; `undefined` when none is here. */
  movedThreadConflict(
    threadId: string,
    turnIds: ReadonlyArray<string>,
  ): Effect.Effect<string | undefined>;
  /**
   * Why `stageMovedWorkspace` would refuse these ids, read without writing anything, so a move
   * can be refused before its files are written; `undefined` when none of them is here.
   */
  movedConflict(
    workspaceId: string,
    threadId: string | undefined,
    turnIds: ReadonlyArray<string>,
  ): Effect.Effect<string | undefined>;
  /**
   * Makes `threadId` the workspace's orchestrator if nobody is, in one statement, so of two
   * concurrent claims one wins. A slot naming a thread that no longer exists counts as empty, and
   * the holder claiming again keeps it. False when another thread holds it, or when the workspace
   * or the claiming thread doesn't exist.
   */
  claimOrchestratorSlot(workspaceId: WorkspaceId, threadId: ThreadId): Effect.Effect<boolean>;
  /** Empties whichever slot `threadId` holds; nothing happens when it holds none. */
  releaseOrchestratorSlot(threadId: ThreadId): Effect.Effect<void>;

  /** Stores a worker's report and returns its sequence number. */
  addWorkerReport(workspaceId: WorkspaceId, report: WorkerReport): Effect.Effect<number>;
  /** A workspace's reports in order, after `afterSeq` when given. */
  listWorkerReports(
    workspaceId: WorkspaceId,
    afterSeq?: number,
  ): Effect.Effect<ReadonlyArray<WorkerReportRecord>>;
  /**
   * The latest report each of `threadIds` filed in the workspace, in that order, leaving out a
   * thread that filed none: found by index, however long the history.
   */
  latestWorkerReports(
    workspaceId: WorkspaceId,
    threadIds: ReadonlyArray<ThreadId>,
  ): Effect.Effect<ReadonlyArray<LatestWorkerReport>>;
  /** The sequence number of the workspace's latest report, 0 with none. */
  latestWorkerReportSeq(workspaceId: WorkspaceId): Effect.Effect<number>;

  /** The orchestration service's delivery state for a workspace, as the JSON it stored. */
  getOutbox(workspaceId: WorkspaceId): Effect.Effect<string | undefined>;
  /** Opaque here: the service owns the schema of what it stores. */
  putOutbox(workspaceId: WorkspaceId, json: string): Effect.Effect<void>;

  /**
   * Appends what a signed-in person did, in the order given and in one transaction, and returns
   * the last entry's sequence number (0 for none).
   */
  appendActorEvents(entries: ReadonlyArray<ActorEventEntry>): Effect.Effect<number>;
  /** What signed-in people did after `afterSeq`, oldest first, at most `limit` (1,000 at most). */
  listActorEvents(options?: {
    readonly afterSeq?: number;
    readonly limit?: number;
  }): Effect.Effect<ReadonlyArray<ActorEventRecord>>;
  /**
   * The name each of `ids` last signed in under (`actor_events`), for those who ever have. A
   * person known only by an embedder's start has no name here.
   */
  personNames(ids: ReadonlyArray<string>): Effect.Effect<ReadonlyMap<string, string>>;
  /** Appends to the workspace's audit and returns the entry's sequence number. */
  appendOrchestrationEvent(
    workspaceId: WorkspaceId,
    entry: OrchestrationEventEntry,
  ): Effect.Effect<number>;
  /**
   * A settings change by chat and its audit, in one transaction: `f` answers the settings to store,
   * or `undefined` when what it was approved against has moved, which writes nothing, audit
   * included. `touched` is as for `updateSettings`.
   */
  updateSettingsAudited(
    f: (settings: Settings) => Settings | undefined,
    touched: ReadonlyArray<FieldPath>,
    audit: SettingsAuditEntry,
  ): Effect.Effect<{ readonly settings: Settings; readonly auditSeq: number } | undefined>;
  /**
   * A workspace change by chat and its audit, in one transaction, with the workspace's own
   * `settings` orchestration event: as `updateSettingsAudited`, for a workspace.
   */
  updateWorkspaceAudited(
    id: WorkspaceId,
    f: (state: WorkspaceState) => WorkspaceState | undefined,
    audit: SettingsAuditEntry,
    holds?: (settings: Settings) => boolean,
  ): Effect.Effect<
    { readonly state: WorkspaceState; readonly auditSeq: number } | undefined,
    NotFound
  >;
  /**
   * A workspace made or changed by chat, all of it or nothing, in one transaction: the
   * repositories it takes in registered as projects where Gram doesn't know them, the workspace
   * as `next` makes it, and its audit with the workspace's own `settings` event. `unchanged` reads
   * what is stored now (absent for a new workspace); when it answers `false`, or `holds` does,
   * nothing is written, the projects included, and the answer is `undefined`.
   */
  commitWorkspaceAudited(change: {
    readonly id: WorkspaceId;
    readonly unchanged: (current: WorkspaceState | undefined) => boolean;
    /** At their canonical roots, in the order `next` receives their projects. */
    readonly register: ReadonlyArray<{ readonly root: string; readonly name: string }>;
    /** The root each known project had when its folder was checked; it must still have it. */
    readonly roots?: Readonly<Record<string, string>>;
    readonly next: (
      current: WorkspaceState | undefined,
      projects: ReadonlyArray<Project>,
    ) => WorkspaceState;
    readonly audit: (state: WorkspaceState) => SettingsAuditEntry;
    /** Read against the app settings in the same transaction; `false` writes nothing. */
    readonly holds?: (settings: Settings) => boolean;
  }): Effect.Effect<
    | {
        readonly state: WorkspaceState;
        readonly auditSeq: number;
        readonly projects: ReadonlyArray<Project>;
      }
    | undefined,
    NotFound
  >;
  /** The latest `limit` settings changes by chat, newest first. */
  listSettingsAudit(limit: number): Effect.Effect<ReadonlyArray<SettingsAuditRecord>>;
  /** The workspace's audit entries at or after `since` (epoch ms), oldest first. */
  listOrchestrationEvents(
    workspaceId: WorkspaceId,
    since: number,
  ): Effect.Effect<ReadonlyArray<OrchestrationEventRecord>>;

  /** The workspace's live feature cards, oldest first; a row that no longer decodes is left out. */
  listFeatureCards(workspaceId: WorkspaceId): Effect.Effect<ReadonlyArray<FeatureCard>>;
  /** Writes a card over the feature's previous one. */
  putFeatureCard(card: FeatureCard): Effect.Effect<void>;
  /**
   * Sets the helper's sentence on a card, only while the card is still at `summary.version`: a
   * summary of an older version never lands on a newer card. Whether it landed.
   */
  putFeatureCardSummary(
    workspaceId: WorkspaceId,
    feature: string,
    summary: FeatureCardSummary,
  ): Effect.Effect<boolean>;

  /**
   * A feature's rename, in one transaction: each worker `holder` spawned for `from` takes `to`, the
   * workspace becomes `workspace(current)`, `cards` are written over the rows they key, and the
   * outbox row becomes `outbox` when one is given. Answers the threads it rewrote.
   */
  renameFeature(input: {
    readonly workspaceId: WorkspaceId;
    readonly holder: ThreadId | undefined;
    readonly from: string;
    readonly to: string;
    readonly workspace: (state: WorkspaceState) => WorkspaceState;
    readonly cards: ReadonlyArray<FeatureCard>;
    readonly outbox: string | undefined;
  }): Effect.Effect<ReadonlyArray<Thread>, NotFound>;

  /** The workspace's orchestration events past `afterSeq` of the `kinds` given, oldest first. */
  listOrchestrationEventsAfter(
    workspaceId: WorkspaceId,
    afterSeq: number,
    kinds: ReadonlyArray<string>,
  ): Effect.Effect<ReadonlyArray<OrchestrationEventRecord>>;
  /** Where the workspace's next memory update reads on from; absent: from its start. */
  getDreamCursor(workspaceId: WorkspaceId): Effect.Effect<DreamCursor | undefined>;
  /** Moves the cursor on to `cursor`, field by field; it never moves back. */
  advanceDreamCursor(workspaceId: WorkspaceId, cursor: DreamCursor): Effect.Effect<void>;

  /** Inserts or replaces a dream's row. */
  putDream(dream: Dream): Effect.Effect<void>;
  /**
   * Final Dream file access under the SQLite connection's transaction lock. Running/binding
   * checks made inside this effect cannot race cancel, close or rebind writes through the store.
   * Stage temp writes before entering; hold this only through the bounded final operation.
   */
  withDreamFileCommit<A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E>;
  getDream(id: DreamId): Effect.Effect<Dream, NotFound>;
  /** A workspace's dreams, newest first. */
  listDreams(workspaceId: WorkspaceId): Effect.Effect<ReadonlyArray<Dream>>;
  /** Every dream still `running`, whatever its workspace: what a restart has to look at. */
  readonly listRunningDreams: Effect.Effect<ReadonlyArray<Dream>>;
  /** Deletes the row; one that isn't there is already deleted. The folder is `DreamFiles`'. */
  removeDream(id: DreamId): Effect.Effect<void>;

  /** How much of each thread a workspace's memory `version` has consolidated, unreadable rows left out. */
  listDreamWatermarks(
    workspaceId: WorkspaceId,
    version: string,
  ): Effect.Effect<ReadonlyArray<DreamWatermark>>;
  /** Makes `marks` the whole of `version`'s set, in one transaction. */
  putDreamWatermarks(
    workspaceId: WorkspaceId,
    version: string,
    marks: ReadonlyArray<DreamWatermark>,
  ): Effect.Effect<void>;
  /** Deletes the marks of `threadIds` from every version of the workspace, digests and all. */
  forgetDreamThreads(
    workspaceId: WorkspaceId,
    threadIds: ReadonlyArray<ThreadId>,
  ): Effect.Effect<void>;
  /** Deletes the marks of every version of the workspace but `keep`, the versions memory kept. */
  pruneDreamWatermarks(workspaceId: WorkspaceId, keep: ReadonlyArray<string>): Effect.Effect<void>;

  /** A thread's stashed drafts, newest first. */
  listStashes(threadId: ThreadId): Effect.Effect<ReadonlyArray<DraftStash>>;
  /** Stores `stash`; returns the thread's oldest stashes it dropped past `DRAFT_STASH_LIMIT`. */
  putStash(stash: DraftStash): Effect.Effect<ReadonlyArray<DraftStash>>;
  /** Deletes a stash and returns it. */
  takeStash(threadId: ThreadId, stashId: StashId): Effect.Effect<DraftStash, NotFound>;
}
