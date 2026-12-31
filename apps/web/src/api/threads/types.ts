import type {
  BabysitBudget,
  SavedDiff,
  CheckoutUsers,
  ClosedThread,
  ReopenedClosedThread,
  MessageId,
  ModelRef,
  PermissionMode,
  PlanEdit,
  QueueItemId,
  RequestAnswer,
  RequestId,
  MessageStatus,
  RespondManyResult,
  RestartMidTurn,
  RestartSessionResult,
  RestoreWorktreeResult,
  ReviewMonitorResult,
  SendResult,
  DeviceNoGrant,
  DeviceOfferAnswer,
  SignedTurnGrant,
  StartSessionResult,
  TaskId,
  ThreadBrowserStatus,
  Thread,
  ThreadHistoryPage,
  ThreadId,
  ThreadLabels,
  ThreadPlan,
  ThreadSearchResult,
  ThreadSummary,
  ToolCallRef,
  ToolOutput,
  ToolOutputEvent,
  TurnId,
  TurnUndoData,
  UserInput,
  WorktreeRemoval,
} from "@gram/contracts";

import type {
  ApiServerEvent,
  ApiThreadFeedEvent,
  CloseThreadOptions,
  CreateThreadInput,
  FeedResume,
  ForkThreadOptions,
  RespondManyAnswer,
  SearchThreadsOptions,
} from "../types";

/** What a message goes out with beside its input. */
export interface SendOptions {
  readonly deviceGrant?: SignedTurnGrant;
  readonly deviceNone?: DeviceNoGrant;
  /** The id the message is sent under, once however often it is tried; made up when absent. */
  readonly clientMessageId?: string;
  /**
   * Told, before it goes, the id its copy will have where the embedding app carries it under
   * another, or `undefined` where the app can't say which.
   */
  readonly arrivesAs?: (id: string | undefined) => void;
  /** Rejects when the answer is lost, for a caller that settles that itself (`messageStatus`). */
  readonly once?: boolean;
}

/** A thread: its feed and history, its turns and queue, and the sidebar and close actions on it. */
export interface ThreadsApi {
  /** The server's events, from a list of all threads on; `dropped` hears each lost connection. */
  events(signal: AbortSignal, dropped?: () => void): AsyncIterable<ApiServerEvent>;
  /**
   * The thread's feed, resubscribed after a drop. `resume` is asked before each subscription where
   * to resume from (`ThreadFeed.resume`); without it, or when it answers `undefined`, each one
   * starts with the recent history.
   */
  threadFeed(
    threadId: ThreadId,
    signal: AbortSignal,
    resume?: () => FeedResume | undefined,
  ): AsyncIterable<ApiThreadFeedEvent>;
  /** The page of history before `before` (`thread.history`). */
  threadHistory(threadId: ThreadId, before: string): Promise<ThreadHistoryPage>;
  /** What tool calls returned, whole, where the feed left it out (`thread.toolOutputs`). */
  toolOutputs(threadId: ThreadId, calls: readonly ToolCallRef[]): Promise<readonly ToolOutput[]>;
  /** A running call's output as it comes, resumed after a drop, until the call ends. */
  watchToolOutput(
    threadId: ThreadId,
    call: ToolCallRef,
    signal: AbortSignal,
  ): AsyncIterable<ToolOutputEvent>;
  createThread(input: CreateThreadInput): Promise<Thread>;
  /**
   * `deviceGrant`: the grant a device the person lends signed for this message, which lets the
   * turn it starts ask that device (`thread.send`). `deviceNone`: why the desktop app gave none.
   */
  send(threadId: ThreadId, input: UserInput, options?: SendOptions): Promise<SendResult>;
  /**
   * Into the running turn, after the tool calls under way; with `interrupt`, the turn stops now
   * and the agent answers it.
   */
  steer(
    threadId: ThreadId,
    input: UserInput,
    options?: SendOptions & { readonly interrupt?: boolean },
  ): Promise<void>;
  /** What became of a message sent under `clientMessageId`; asks only, and sends nothing. */
  messageStatus(threadId: ThreadId, clientMessageId: string): Promise<MessageStatus>;
  /** Until the turn of the message sent with `offer` wants the person's computer, or can't. */
  deviceWanted(
    threadId: ThreadId,
    offer: string,
    signal?: AbortSignal,
  ): Promise<{ readonly wanted: boolean }>;
  /** What the desktop app answered once the turn wanted it (`thread.deviceAnswer`). */
  deviceAnswer(
    threadId: ThreadId,
    offer: string,
    answer: DeviceOfferAnswer,
  ): Promise<{ readonly bound: boolean }>;
  interrupt(threadId: ThreadId): Promise<void>;
  /** Resumes a thread waiting out a provider limit now. */
  resumeLimitWait(threadId: ThreadId): Promise<void>;
  /** Resumes a thread whose last turn a lost machine cut off, with Gram's note of what happened. */
  resumeAfterMachineLost(threadId: ThreadId): Promise<void>;
  /**
   * Makes the thread's folder on its machine from its branch without its saved work, which is gone
   * from the remote (`ThreadError.code` `kept-work-gone`): the person's choice to drop it.
   */
  restoreFromBranch(threadId: ThreadId): Promise<void>;
  /** One thread as the list of all of them has it, with its long texts. */
  threadSummary(threadId: ThreadId): Promise<ThreadSummary>;
  /** The diff behind `Thread.savedWork`, while this Gram still holds it; `saved` absent if not. */
  wholeThread(threadId: ThreadId): Promise<Thread>;
  savedDiff(threadId: ThreadId): Promise<{ readonly saved?: SavedDiff }>;
  /** Stops a thread's limit wait; it stands failed until the user sends. */
  cancelLimitWait(threadId: ThreadId): Promise<void>;
  /**
   * Restarts the agent session on the same conversation, so the agent reads its config from disk
   * again (`thread.restartSession`). `midTurn` is what a running turn gets: `afterTurn` by default.
   */
  restartSession(threadId: ThreadId, midTurn?: RestartMidTurn): Promise<RestartSessionResult>;
  /**
   * Opens a cold thread's session with no turn (`thread.startSession`), which connects its MCP
   * servers as a message would; `open` when one is open or opening already.
   */
  startSession(threadId: ThreadId): Promise<StartSessionResult>;
  /**
   * Stops one of the agent's background tasks. Rejects with `NotFound` when it isn't running and
   * `InvalidState` when the agent can't stop one; its end arrives as a `thread.background` event.
   */
  stopTask(threadId: ThreadId, taskId: string): Promise<void>;
  /**
   * With `shown`, the card's key as it was listed (`PendingRequest.shown`): a card the agent put
   * up again under the id since rejects it with `RequestNotFound`, so an answer is never given to
   * something it wasn't given for.
   */
  respond(
    threadId: ThreadId,
    requestId: RequestId,
    answer: RequestAnswer,
    shown?: string,
  ): Promise<void>;
  /**
   * Several answers in one round trip, given in order. Never rejects for one of them: a request
   * already answered or a thread since closed says so in its own row, and the rest still go out.
   */
  respondMany(answers: readonly RespondManyAnswer[]): Promise<readonly RespondManyResult[]>;
  setMode(threadId: ThreadId, mode: PermissionMode): Promise<void>;
  setModel(threadId: ThreadId, model: ModelRef): Promise<void>;
  /**
   * Moves a plain thread or a worker to the other agent on `target` ("Continue in Codex…"): a
   * fresh session there, given a handoff. Resolves once the switch is claimed; `sessionSwitch`
   * follows it. `note: false` skips the old session's note turn. Rejects with `InvalidState`, in
   * words the user reads, when the thread can't move now.
   */
  switchAgent(
    threadId: ThreadId,
    target: ModelRef,
    options?: { readonly note?: boolean },
  ): Promise<void>;
  /**
   * Starts a plain thread or a worker fresh on `model` in the same thread and checkout, where its
   * session can't carry over ("Start fresh in Claude Code…"): the new session reads the thread's
   * recent turns. Rejects with `InvalidState`, in words the user reads, when it can't now.
   */
  startFreshOn(threadId: ThreadId, model: ModelRef): Promise<void>;
  rename(threadId: ThreadId, title: string): Promise<void>;
  /** Gives the thread a folder outside its checkout; resolves to the folder granted. */
  addDirectory(threadId: ThreadId, path: string): Promise<string>;
  /**
   * The user's edit of the thread's plan: every step, in order. Changed and new steps become the
   * user's, which the agent's `set_plan` keeps. Resolves to the saved plan, `null` when the edit
   * emptied it; the change also arrives as `thread.plan`.
   */
  setPlan(threadId: ThreadId, plan: PlanEdit): Promise<ThreadPlan | null>;
  pin(threadId: ThreadId, pinned: boolean): Promise<void>;
  park(threadId: ThreadId, parked: boolean): Promise<void>;
  /** Trusts the folder a move brought to this computer (`arrivedUntrusted`), from its next session. */
  trustFolder(threadId: ThreadId): Promise<void>;
  /** Marks the thread done (`completedReason: "user"`), or reopens it; it stays until reopened. */
  markCompleted(threadId: ThreadId, completed: boolean): Promise<void>;
  /** The manually ordered sidebar, top to bottom; each thread's `sortOrder` becomes its index. */
  reorderThreads(threadIds: readonly ThreadId[]): Promise<void>;
  label(threadId: ThreadId, labels: ThreadLabels): Promise<void>;
  markUnread(threadId: ThreadId, unread: boolean): Promise<void>;
  /**
   * Snoozes the thread until `until` (epoch ms), or with `null` brings it back now. It comes back
   * unread at that time, or sooner when it asks something or fails. Resolves to the thread.
   */
  snooze(threadId: ThreadId, until: number | null): Promise<Thread>;
  /**
   * Gives the thread your browser, or takes it back (`Thread.browser`); its session reopens once
   * idle. Its agent's consent in Settings still decides whether a session gets it.
   */
  setBrowser(threadId: ThreadId, browser: boolean): Promise<Thread>;
  /** Whether the thread's next session gets your browser, as the server opens it. */
  threadBrowserStatus(threadId: ThreadId): Promise<ThreadBrowserStatus>;
  /**
   * Babysit mode on the thread's PR. Enabling binds the branch's PR if needed, turns on its review
   * monitor and resets the counters; the change arrives as `thread.upsert`.
   */
  threadSetBabysit(threadId: ThreadId, enabled: boolean, budget?: BabysitBudget): Promise<Thread>;
  /**
   * Watches review-bot rounds on the thread's PR, binding the branch's PR first if none is bound.
   * The change arrives as `thread.upsert`.
   */
  threadSetReviewMonitor(threadId: ThreadId, enabled: boolean): Promise<ReviewMonitorResult>;
  /**
   * Stops the thread and removes it from the list. Its folder stays on disk unless
   * `options.removeWorktree`; a dirty worktree then rejects with `WorktreeDirty` unless forced.
   */
  closeThread(threadId: ThreadId, options?: CloseThreadOptions): Promise<WorktreeRemoval>;
  /**
   * Recreates the thread's worktree deleted outside Gram, on its branch; with `fromPr`, a
   * branch gone from the repo and `origin` comes back from its PR's head.
   */
  restoreWorktree(threadId: ThreadId, from?: "pr" | "default"): Promise<RestoreWorktreeResult>;
  /** The last closed threads, newest first, each marked with what changed since. */
  listClosedThreads(): Promise<readonly ClosedThread[]>;
  /**
   * Takes the newest closed thread off the list and opens it again, its place in a workspace
   * included, or names the thread that shows its session; `null` when there are none.
   */
  reopenClosedThread(): Promise<ReopenedClosedThread | null>;
  /** Permission rules approved in the thread's worktree that the main checkout doesn't have yet. */
  pendingPermissions(threadId: ThreadId): Promise<readonly string[]>;
  /**
   * Rewinds the conversation to `toMessageId`: an assistant target is kept, a user target is
   * removed (it's about to be replaced by an edit). `files` also restores the working tree. The
   * feed re-sends `messages` afterwards.
   */
  rewind(threadId: ThreadId, toMessageId: MessageId, files: boolean): Promise<void>;
  /**
   * Puts the files one finished turn changed back as they were before it, and only those. Refused
   * (`InvalidState`, nothing touched) while the agent works, when one of those files changed again
   * since, or when the turn's changes are committed. The feed gets a `turn-undo` receipt.
   */
  undoTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnUndoData>;
  /** A new thread with the conversation up to `options.fromMessageId`; `forkedFrom` names the source. */
  forkThread(threadId: ThreadId, options?: ForkThreadOptions): Promise<Thread>;
  /** Full-text search over messages, across threads or within `options.threadId`. */
  searchThreads(query: string, options?: SearchThreadsOptions): Promise<ThreadSearchResult>;
  queueEdit(threadId: ThreadId, itemId: QueueItemId, input: UserInput): Promise<void>;
  /** Every queued item id, in the new order. */
  queueReorder(threadId: ThreadId, itemIds: readonly QueueItemId[]): Promise<void>;
  queueRemove(threadId: ThreadId, itemId: QueueItemId): Promise<void>;
  /** Injects a queued item into the running turn; it leaves the queue only once the agent takes it. */
  queueSteer(threadId: ThreadId, itemId: QueueItemId): Promise<void>;
  acceptTask(threadId: ThreadId, taskId: TaskId): Promise<Thread>;
  dismissTask(threadId: ThreadId, taskId: TaskId): Promise<void>;
  /**
   * A worktree on the PR's head branch in `projectRoot` and a thread there following the PR. `repo`
   * (`owner/repo`) defaults to the project's own repository.
   */
  prCheckout(projectRoot: string, number: number, repo?: string): Promise<Thread>;
  /** The open threads (parked ones too) already using the checkout at `path`. */
  checkoutUsers(path: string): Promise<CheckoutUsers>;
}
