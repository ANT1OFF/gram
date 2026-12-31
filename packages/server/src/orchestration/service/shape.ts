import type { BriefFooters } from "../user-words.ts";
import type { OfferedModel } from "../../embedding/worker-machines.ts";
import type { UsageWindow } from "../subscription-usage.ts";
import type { MemoryQuestionsShape } from "./memory-questions.ts";
import type {
  AppToolError,
  InvalidState,
  NextItem,
  NotFound,
  WorkspaceId,
  FeatureCards,
  AgentUnavailable,
  Autonomy,
  BriefPriority,
  OrchestratorHandoffReason,
  ModelRef,
  ReopenedMembership,
  RoutineState,
  OrchestratorCharter,
  PermissionMode,
  OrchestratorLedger,
  JoinTarget,
  Project,
  ProjectId,
  ReasoningVariant,
  Thread,
  ThreadId,
  ThreadNotFound,
  WorkerAnswer,
  WorkerQuestion,
  WithdrawnHow,
  AskQuestionInput,
  AnswerWorkerQuestionInput,
  DismissWorkerQuestionInput,
  WorkerReport,
  WorkerReportState,
  WorkerState,
  WorkspaceShared,
  WorkspaceState,
  StartTaskInput,
  TaskModelSelection,
  SettingsRequirement,
  SettingsWrite,
  WorkerPlacement,
  UserInput,
  MergeHoldAtSpawn,
} from "@gram/contracts";
import type * as Arr from "effect/Array";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { ClosedWorker, SettingsAuditEntry } from "../../persistence/thread-store.ts";
import type { WordsSource } from "../../persistence/words-sources.ts";
import type { TextKey } from "../../persistence/workspace-texts.ts";
import type { WakeInput } from "../../wakes/thread-wakes.ts";
import type { CreateThreadInput } from "../../runtime/thread-runtimes.ts";
import type { RouteAlternative, RouteOffer } from "../limit-pause.ts";
import type { BriefWords, SentRequest, StoredHeldBrief } from "../outbox.ts";
import type { WorkerAdmissionHook } from "./worker-admitting.ts";
import type { RosterEntry } from "../rules.ts";

/** A thread with authority, and the workspace it has it over. */
export interface Authority {
  readonly thread: Thread;
  readonly state: WorkspaceState;
}

/**
 * Which routine a spawn is a run of, as the run decided it: by id and its name then, whether it is
 * the user's Run now, and the generation and schedule a scheduled run was decided on. Kept on a
 * held brief, so its release is admitted against the routine as it is then.
 */
export interface RoutineRef {
  readonly id: string;
  readonly name: string;
  readonly manual?: true;
  readonly generation?: number;
  readonly scheduleKey?: string;
  /** An event routine's run: the events it delivers, as its brief says them (fenced). */
  readonly event?: string;
}

/**
 * The routines engine's admission of a run's spawn (`routines/routines.ts`), called by `spawnFor`
 * with the spawn lock held, for every launch of a routine's worker: a scheduled run, Run now, a
 * held brief's release, a half-made worker's recovery. The routine as the charter has it now: the
 * spawn input rewritten with exactly its values, or why it doesn't launch.
 */
export type RoutineAdmission = (
  state: WorkspaceState,
  input: SpawnWorkerInput,
  held?: StoredHeldBrief,
) => Effect.Effect<SpawnWorkerInput | { readonly refuse: string; readonly unanswered?: true }>;

/** `spawn_worker`'s input once the tool has decoded it. */
export interface SpawnWorkerInput {
  readonly project: string;
  /** Further projects the worker gets a worktree in, on the same branch. */
  readonly alsoIn?: ReadonlyArray<string> | undefined;
  readonly feature: string;
  readonly title: string;
  readonly brief: string;
  readonly branch?: string | undefined;
  readonly base?: string | undefined;
  /** The joined machine to make its worktrees on, by name or id; this one when absent. */
  readonly machine?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: ReasoningVariant | undefined;
  readonly scope?: ReadonlyArray<string> | undefined;
  /** The issue it is for, as the host is told when it decides on the spawn. */
  readonly issue?: string | undefined;
  readonly readAlso?: ReadonlyArray<string> | undefined;
  readonly clientRequestId?: string | undefined;
  /** The group the feature joins, made if need be. */
  readonly group?: string | undefined;
  /**
   * Which repository each repo Gram didn't know yet was, by its folder, when `pinRepos`
   * pinned it before the card (`repoIdentity`); set by the tool's `resolve`, never by the agent.
   */
  readonly identities?: Readonly<Record<string, string>> | undefined;
  /** Whose words `brief` holds, as the tool's `resolve` made it; never set by the agent. */
  readonly briefWords?: BriefWords | undefined;
  /** The worker-machine provider's offered models (`OfferedModel`), set by `workerSandbox`. */
  readonly offeredModels?: ReadonlyArray<OfferedModel> | undefined;
  /** `low` may be held near a subscription limit until it resets (`HeldBrief`). */
  readonly priority?: BriefPriority | undefined;
  /**
   * `stay` keeps the model at a limit after a route offer (`routeAtLimit`): the spawn is held,
   * paused or queued as it would be with routing off.
   */
  readonly atLimit?: "stay" | undefined;
  /** The brief's checklist, seeded as the worker's first plan; kept with a held brief. */
  readonly plan?: ReadonlyArray<string> | undefined;
  /**
   * Give the worker the user's browser (`Thread.browser`), where `workspaces.workerBrowser` and
   * its agent's consent allow when it spawns; otherwise it starts without, with a warning.
   */
  readonly browser?: boolean | undefined;
  /** Every merge of its pull requests starts held for this, by its orchestrator (`spawnedBy`). */
  readonly mergeHold?: MergeHoldAtSpawn | undefined;
  /**
   * The routine whose due run this is (`routines/routines.ts`), kept on the worker's `spawnedBy`;
   * set by the routines engine alone, never by the agent's tool.
   */
  readonly routine?: RoutineRef | undefined;
  /**
   * Nobody is there to answer a card: a routine's run. Whatever would ask the user (one worker past
   * the charter's cap, a repo outside the workspace, the limit threshold's question) refuses
   * instead, with `unattended:` and why; the cap and the workspace's repos are checked under the
   * spawn's own lock, so no other spawn lands between the check and the worker. Kept on a brief it
   * held, so the brief's release is admitted the same way. Set by the routines engine alone, never
   * by an agent's tool.
   */
  readonly unattended?: true | undefined;
  /**
   * The approval gate let the call through with no card, on a count it read before the spawn lock:
   * the cap and the workspace's repos are checked again under the lock, and what would have needed
   * the user's card is refused, so a burst of calls never starts more workers than the cap. Set by
   * the tool's handler alone, never by the agent.
   */
  readonly uncarded?: true | undefined;
  /**
   * The user's card let the call through: the live workers its card counted when it asked for one
   * past the cap, or -1 when it asked about something else. Counted again under the spawn lock, so
   * a yes given for a count since passed starts no worker. Set by the tool's handler alone.
   */
  readonly carded?: number | undefined;
  /**
   * Where `sandbox` put it, kept on the worker's `spawnedBy` for its row; set by the tool's
   * `resolve`, never by the agent directly.
   */
  readonly placement?: WorkerPlacement | undefined;
  /**
   * The embedding host's conversations the orchestrator owns and hands to the worker
   * (`embedding/conversations.ts`), by id.
   */
  readonly conversations?: ReadonlyArray<string> | undefined;
}

/** What `spawn_worker` tells the orchestrator about a low-priority brief it held instead. */
export interface HeldSpawn {
  readonly held: true;
  /** The held brief's id, as the ledger's `held` lists it. */
  readonly id: string;
  readonly feature: string;
  readonly title: string;
  readonly project: string;
  /** Epoch ms the brief becomes eligible for release or a recovery probe. */
  readonly until: number;
  readonly note: string;
  /**
   * With `routeAtLimit` on, the worker models clear of the limit it could be retargeted to
   * instead (`manage_held_spawn`); absent when routing is off or none is clear.
   */
  readonly alternatives?: ReadonlyArray<RouteAlternative>;
}

/** What a delegated `send_message` did, as `sendOnce` records it. */
export type SentMessage = Omit<SentRequest, "at" | "fingerprint">;

/** A retried `send_message` that `sendOnce` answered from its record. */
export interface RepeatedSend extends SentMessage {
  readonly repeated: true;
}

/** A stage for a feature or a group, exactly one of the two, as `set_stage` and the user's RPC give it. */
export interface StageInput {
  readonly feature?: string | undefined;
  readonly group?: string | undefined;
  readonly stage: string;
  readonly plan?: ReadonlyArray<string> | undefined;
  readonly note?: string | undefined;
}

/** A feature's group, or none to take it out of the one it is in. */
export interface GroupInput {
  readonly feature: string;
  readonly group?: string | undefined;
}

/** `answer_worker`'s input once the tool has decoded it. */
export interface AnswerWorkerInput {
  readonly threadId: string;
  readonly requestId: string;
  readonly answer: string;
}

/** A worktree a worker holds in a repo other than its own, as the tools name it. */
export interface WorkerWorktree {
  readonly project: string;
  readonly worktree: string;
  readonly branch?: string | undefined;
}

/** `add_worker_repo`'s input once the tool has decoded it. */
export interface AddWorkerRepoInput {
  readonly threadId: string;
  readonly project: string;
  /**
   * Which repository each repo Gram didn't know yet was, by its folder, when `pinRepos`
   * pinned it before the card (`repoIdentity`); set by the tool's `resolve`, never by the agent.
   */
  readonly identities?: Readonly<Record<string, string>> | undefined;
}

/** What `add_worker_repo` tells the orchestrator: the worktree it made, and that the worker was told. */
export interface AddedWorkerRepo extends WorkerWorktree {
  readonly threadId: ThreadId;
  readonly title: string;
  /** Whether the message naming the worktree was steered in, went out at once, or waits behind the turn. */
  readonly delivered: "steered" | "sent" | "queued";
}

/** How a thread joins a workspace as a worker, from the user's menu or `adopt_thread`. */
export interface JoinInput {
  /** The feature it goes under; without one, it is named from its branch or its title. */
  readonly feature?: string | undefined;
  readonly group?: string | undefined;
  /**
   * An existing git worktree the thread is to work in from now on, when that isn't its checkout:
   * a thread that made one with its shell, in a repo Gram knows. It moves there once idle.
   */
  readonly worktree?: string | undefined;
}

/** `adopt_thread`'s input: the thread to take on, and how it joins. */
export interface AdoptThreadInput extends JoinInput {
  readonly threadId: string;
  /**
   * What the card was raised on (`pinAdopt`): the project it works in, the branch of its checkout
   * and the repos it adds. Set by the tool's `resolve`, never by the agent; the handler refuses a
   * plan that no longer matches it.
   */
  readonly pinned?: AdoptPin | undefined;
}

/** What `adopt_thread`'s card named, which the call after the user's yes must still be. */
export interface AdoptPin {
  readonly project: ProjectId;
  /** The folder it works in, and which folder that was (`folderIdentity`). */
  readonly worktree: string;
  readonly folder?: string | undefined;
  readonly branch?: string | undefined;
  /** Each repo it adds, by project id, as the repository found at its root (`repoIdentity`). */
  readonly outside: Readonly<Record<string, string>>;
}

/** What `adopt_thread` tells the orchestrator about the worker it took on. */
export interface AdoptedThread {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly feature: string;
  readonly project: string;
  readonly branch?: string | undefined;
  readonly worktree: string;
  /** The workspace it was a worker of before, by name. */
  readonly movedFrom?: string | undefined;
}

/** What `spawn_worker` tells the orchestrator about the worker it made, or had already made. */
export interface SpawnedWorker {
  /** The base actually chosen on the worker's machine, when a new branch was made. */
  readonly base?: string | undefined;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly feature: string;
  readonly project: string;
  readonly branch?: string | undefined;
  readonly worktree: string;
  /** Its worktrees in the `alsoIn` repos. */
  readonly alsoIn?: ReadonlyArray<WorkerWorktree> | undefined;
  /** The worker model it runs on, as `agent:model`. */
  readonly model: string;
  readonly mode: Thread["mode"];
  /** Present when the same `clientRequestId` had already made this worker. */
  readonly existing?: true | undefined;
  readonly warning?: string | undefined;
  /** Advisory subscription usage for the chosen model, independent of spawn warnings. */
  readonly usageNote?: string;
  /** Its login is at a usage limit: the brief is queued, and starts at the reset on its own. */
  readonly queued?: string | undefined;
}

/** What `Orchestration.reopen` asks `create` to put in a reopened thread's row. */
export type ReopenFields = Pick<
  CreateThreadInput,
  "role" | "workspaceId" | "spawnedBy" | "deferOpen"
>;

export interface OrchestrationShape {
  readonly listWorkspaces: Effect.Effect<ReadonlyArray<WorkspaceState>>;
  /**
   * Creates a workspace with `charter`, else with the default charter and the app's roster; with
   * `id`, renames one and replaces its projects, and refuses a charter (`setCharter` changes one).
   */
  saveWorkspace(input: {
    readonly id?: WorkspaceId | undefined;
    readonly name: string;
    readonly projectIds: WorkspaceState["workspace"]["projectIds"];
    readonly homeProjectId: ProjectId;
    readonly charter?: OrchestratorCharter | undefined;
    /** Its machine's environment: null goes back to the default, absent keeps what it has. */
    readonly environment?: string | null | undefined;
    /** Refuses the save when the workspace's name or projects are no longer these. */
    readonly expected?: Pick<WorkspaceState["workspace"], "name" | "projectIds"> | undefined;
  }): Effect.Effect<WorkspaceState, NotFound | InvalidState>;
  /**
   * A workspace made or changed by chat that the user approved, all of it or nothing. With
   * `expected` it is applied only while the stored workspace still equals it in name, projects,
   * home and charter; without, a new workspace is made. The repositories in `register` become
   * projects in the same transaction as the workspace and its audit. The checks are
   * `saveWorkspace`'s and `setCharter`'s, and what each sets off follows the write. `undefined`
   * when the workspace moved: nothing was written.
   */
  commitWorkspace(change: {
    readonly expected?: WorkspaceState | undefined;
    readonly name: string;
    /** In order: a project Gram knows, or a repository to register at its canonical root. */
    readonly projects: ReadonlyArray<
      { readonly projectId: ProjectId } | { readonly root: string; readonly name: string }
    >;
    /** One of `projects`, by the same id or root. */
    readonly home: { readonly projectId: ProjectId } | { readonly root: string };
    readonly charter: OrchestratorCharter;
    /**
     * Refuses a folder the workspace may not grant. Run under the commit's locks for every
     * project of the result, kept, added and home alike, just before its transaction.
     */
    readonly grant: (root: string) => Effect.Effect<void, InvalidState | NotFound>;
    readonly audit: (state: WorkspaceState) => SettingsAuditEntry;
    /** App settings the card was drawn from; checked in the same transaction. */
    readonly requires?: ReadonlyArray<SettingsRequirement> | undefined;
  }): Effect.Effect<
    | {
        readonly state: WorkspaceState;
        readonly auditSeq: number;
        readonly projects: ReadonlyArray<Project>;
      }
    | undefined,
    NotFound | InvalidState
  >;
  /**
   * The workspace's memory directory stays on disk: what an orchestrator learned is the user's,
   * and removing a workspace is no request to delete it.
   */
  removeWorkspace(workspaceId: WorkspaceId): Effect.Effect<void, NotFound | InvalidState>;
  /**
   * The workspace's orchestrator thread, created with the slot when nobody holds it; `projectId`
   * names that project's one-project workspace, made on first use. A parked holder is returned as
   * it is.
   */
  open(
    target:
      | { readonly workspaceId: WorkspaceId }
      | {
          readonly projectId: ProjectId;
          /** The level the workspace starts at if this makes it; one that exists keeps its own. */
          readonly autonomy?: Autonomy | undefined;
        },
    selected?: ModelRef,
    requireNew?: boolean,
  ): Effect.Effect<Thread, NotFound | InvalidState | AgentUnavailable>;
  /**
   * The orchestrator of a workspace made for a thread profile (`ThreadProfile.role`): the
   * workspace is made under `workspaceId` on the first call, at `charter`, with one project at
   * `projectRoot`, and marked `fromProfile`; its orchestrator is then the thread `create` makes,
   * given the slot. Asked again, the workspace is found and a living orchestrator answered as it is.
   * Refused where the orchestrator would run on another model than `model`.
   */
  openFromProfile<E>(input: {
    readonly workspaceId: WorkspaceId;
    readonly name: string;
    readonly projectRoot: string;
    readonly charter: OrchestratorCharter;
    readonly model: ModelRef;
    /** Makes the orchestrator's thread, with `deferOpen`, role `orchestrator` and these. */
    readonly create: (fields: {
      readonly model: ModelRef;
      readonly mode: Thread["mode"];
      readonly title: string;
      readonly workspaceId: WorkspaceId;
    }) => Effect.Effect<Thread, E>;
  }): Effect.Effect<Thread, E | NotFound | InvalidState | AgentUnavailable>;
  /**
   * A new workspace in `projects`, home first, and its orchestrator, under an id the caller
   * chose: asked again, it answers the workspace and orchestrator already there, without finding `projects`.
   * `name` defaults to the home project's; a taken one is numbered. Every setting but `autonomy`, `model` (the orchestrator's) and `workerModel` (what its
   * workers run on unless told otherwise) is a new workspace's default. One whose orchestrator can't open is taken away again.
   * With an `environment` its machine has to be online first: until then this is refused with
   * `WORKSPACE_MACHINE_NOT_RUNNING` and makes nothing.
   */
  startNew<E>(input: {
    readonly workspaceId: WorkspaceId;
    readonly projects: Effect.Effect<Arr.NonEmptyReadonlyArray<Project>, E>;
    readonly name?: string | undefined;
    readonly autonomy?: Autonomy | undefined;
    readonly model?: ModelRef | undefined;
    readonly workerModel?: ModelRef | undefined;
    readonly environment?: string | undefined;
  }): Effect.Effect<
    {
      readonly thread: Thread;
      readonly name: string;
      readonly autonomy: Autonomy;
      readonly created: boolean;
    },
    E | NotFound | InvalidState | AgentUnavailable
  >;
  taskPreflight(
    input: Pick<StartTaskInput, "target" | "autonomy" | "orchestrator">,
  ): Effect.Effect<TaskModelSelection, NotFound | InvalidState | AgentUnavailable>;
  /**
   * Starts the handoff for a running orchestrator. Without a holder the pick is applied
   * during task startup, after validating the selection.
   */
  prepareTaskOrchestrator(
    input: Pick<StartTaskInput, "target" | "orchestrator">,
  ): Effect.Effect<"switch" | "fresh" | undefined, NotFound | InvalidState>;
  /** Resolve outside the edit lock, then refuse stale evidence before startup side effects. */
  withTaskStartup<A, E>(
    input: Pick<StartTaskInput, "target" | "autonomy" | "orchestrator">,
    selected: TaskModelSelection | undefined,
    run: (open: ReturnType<OrchestrationShape["open"]>) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E | NotFound | InvalidState | AgentUnavailable>;
  /**
   * A changed `autonomy` reloads the orchestrator's session and its live workers' once each is
   * idle: a session's outward gate and what its prompt says about asking are fixed when it opens.
   * Lowering it from `full` is refused, with the threads in the way named, while the orchestrator
   * or a live worker couldn't open under a gate (`gateNeeds`). Once asked it finishes, as do
   * `editCharter` and `changeCharter`: a window closed while it waits interrupts it to no effect.
   */
  setCharter(
    workspaceId: WorkspaceId,
    charter: OrchestratorCharter,
  ): Effect.Effect<WorkspaceState, NotFound | InvalidState>;
  /** Pausing is the user's (`reason: "user"`); resuming clears a pause of any reason and wakes once. */
  setPaused(
    workspaceId: WorkspaceId,
    paused: boolean,
  ): Effect.Effect<WorkspaceState, NotFound | InvalidState>;
  /**
   * An approved change by chat to the charter: `writes` applied to the charter as it is stored
   * when the write runs, only while each field still holds its `before`, with the audit row in the
   * same transaction; the UI's checks and what a charter change sets off are as for `setCharter`.
   * `InvalidState` when a field has moved: nothing was written.
   */
  changeCharter(
    workspaceId: WorkspaceId,
    writes: ReadonlyArray<SettingsWrite>,
    audit: SettingsAuditEntry,
    requires?: ReadonlyArray<SettingsRequirement>,
  ): Effect.Effect<
    { readonly state: WorkspaceState; readonly auditSeq: number },
    NotFound | InvalidState
  >;
  /**
   * A pause or resume with its audit row, as `changeCharter`: only from the state it was asked
   * against. No agent reaches it: pausing and resuming are the user's alone.
   */
  changePaused(
    workspaceId: WorkspaceId,
    paused: boolean,
    audit: SettingsAuditEntry,
  ): Effect.Effect<
    { readonly state: WorkspaceState; readonly auditSeq: number },
    NotFound | InvalidState
  >;
  /**
   * Runs `launch` unless the workspace is paused, read at once and with no pause able to land until
   * it is done: a merge's launch, the last step after its yielding checks. A launch under way is in
   * flight, and a pause waits for it rather than pretend it can call it back. `undefined` when
   * paused or gone.
   */
  launchUnlessPaused<A, E, R>(
    workspaceId: WorkspaceId,
    launch: Effect.Effect<A, E, R>,
  ): Effect.Effect<A | undefined, E, R>;
  /**
   * The workspace's worker models as they run here, entries that follow a tier resolved, each
   * marked `unavailable` with why when it can't be spawned on: what `list_workers` shows.
   * Undefined when the charter names none.
   */
  workerRoster(
    workspaceId: WorkspaceId,
  ): Effect.Effect<ReadonlyArray<RosterEntry> | undefined, NotFound>;
  ledger(workspaceId: WorkspaceId): Effect.Effect<OrchestratorLedger, NotFound>;
  /**
   * The ledger now, then again whenever something it shows changes, `LEDGER_WATCH_DEBOUNCE` after
   * the last change; one that reads as the last one sent did is left out. Ends with its consumer.
   */
  watchLedger(workspaceId: WorkspaceId): Stream.Stream<OrchestratorLedger, NotFound>;
  /**
   * The workspace's feature cards, brought up to date with the ledger first: a card whose feature
   * shows anything new gets the next version, and is persisted before it is returned.
   */
  featureCards(workspaceId: WorkspaceId): Effect.Effect<FeatureCards, NotFound>;
  /**
   * The cards now, then again whenever one of them changes (a worker's status, now line, PR or
   * stage), `LEDGER_WATCH_DEBOUNCE` after the last change. Ends with its consumer.
   */
  watchFeatureCards(workspaceId: WorkspaceId): Stream.Stream<FeatureCards, NotFound>;
  /**
   * The user's stage for a feature or a group. The orchestrator is told in its next digest,
   * which this alone doesn't send. `InvalidState` carries why a stage was refused.
   */
  setStage(
    workspaceId: WorkspaceId,
    input: StageInput,
  ): Effect.Effect<WorkspaceState, NotFound | InvalidState>;
  /** The user's grouping of a feature; without a group, its removal from the one it is in. */
  setGroup(
    workspaceId: WorkspaceId,
    input: GroupInput,
  ): Effect.Effect<WorkspaceState, NotFound | InvalidState>;
  /**
   * The user's Archive on a feature: parks each of its workers, so the ledger reads them archived
   * and the feature leaves the Work list. Refused while one of them runs or waits on the user, which
   * parking would only hide. The orchestrator is told in its next digest. Answers the threads parked.
   */
  archiveFeature(
    workspaceId: WorkspaceId,
    feature: string,
  ): Effect.Effect<ReadonlyArray<ThreadId>, NotFound | InvalidState>;
  /**
   * The user's Pause or Resume on a feature. Paused, its running workers are interrupted, nothing
   * about its workers wakes the orchestrator, which can't message them or spawn for the feature, and
   * its held briefs wait. The orchestrator reads either in its next digest; a resume wakes it.
   */
  setFeaturePaused(
    workspaceId: WorkspaceId,
    feature: string,
    paused: boolean,
  ): Effect.Effect<WorkspaceState, NotFound | InvalidState>;
  /**
   * The user's Rename of a feature: in one transaction its workers, stage, groups, pause, card,
   * held briefs and the outbox's snapshots take the new slug, and the next digest says so. Refused
   * for a name that isn't a slug and for one another feature has. Branches keep their names. The
   * new slug.
   */
  renameFeature(
    workspaceId: WorkspaceId,
    feature: string,
    to: string,
  ): Effect.Effect<string, NotFound | InvalidState>;
  /** Makes a worker a plain thread; its session reloads once idle to lose the worker's tools. */
  detach(threadId: ThreadId): Effect.Effect<Thread, ThreadNotFound | InvalidState>;
  /**
   * The user's Add to workspace… and Move to workspace…: the thread becomes a worker of the
   * workspace's orchestrator, leaving the one it was a worker of. `addRepos` is the user's yes to
   * its repos joining the workspace too; without it, a repo outside the workspace is refused.
   */
  joinWorkspace(
    threadId: ThreadId,
    workspaceId: WorkspaceId,
    input: JoinInput & { readonly addRepos?: boolean | undefined },
  ): Effect.Effect<Thread, ThreadNotFound | NotFound | InvalidState>;
  /**
   * The workspaces the thread can join or move to, and the names of its repos each would add,
   * matched to projects by resolved path as the join itself matches them.
   */
  joinTargets(threadId: ThreadId): Effect.Effect<ReadonlyArray<JoinTarget>, ThreadNotFound>;
  /**
   * `adopt_thread`'s plan pinned before its card, or the refusal it would meet: the call is
   * refused before the user is asked rather than after. Reads only; the tool's `resolve`.
   */
  pinAdopt(callerId: ThreadId, input: AdoptThreadInput): Effect.Effect<AdoptPin, AppToolError>;
  /** `adopt_thread`'s card: what joins, from where, and any repo or cap it crosses. Reads only. */
  describeAdopt(callerId: ThreadId, input: AdoptThreadInput): Effect.Effect<string>;
  /** `adopt_thread`, once the user has said yes on its card. */
  adoptThread(
    callerId: ThreadId,
    input: AdoptThreadInput,
  ): Effect.Effect<AdoptedThread, AppToolError>;
  /**
   * Replaces the orchestrator's agent session with a fresh one under the same thread, the memory
   * as the bridge: a checkpoint prompt first, then, when that turn has ended, the fresh
   * session and a `boot` digest. Returns once it is under way, not once it is done. `InvalidState`
   * without an orchestrator, while another handoff is running, and for a thread that has ended.
   * An orchestrator in `error` skips the checkpoint. With a `target` it is a switch: the
   * checkpoint also writes the handoff note (unless `note` is false), and the boot digest carries
   * it with the last exchanges with the user; out of usage or in `error`, it is limit mode, the
   * new session writing the note in its boot turn. Without a `target`, `checkpoint: false` skips
   * the checkpoint: the running turn is stopped as Stop does (its open cards declined) and the
   * fresh session starts at once.
   */
  handoff(
    workspaceId: WorkspaceId,
    reason: OrchestratorHandoffReason,
    target?: ModelRef,
    options?: {
      readonly note?: boolean;
      readonly checkpoint?: boolean;
      /**
       * With `target`: a fresh session that opens on it (`HandoffMarker.freshOn`) rather than a
       * switch that carries this session over. For where the switch can't happen.
       */
      readonly fresh?: boolean;
    },
  ): Effect.Effect<Thread, NotFound | InvalidState>;
  /**
   * Holds `input` for the session a running fresh session opens, sent once it is open: a task that
   * started the orchestrator fresh on its pick. False, holding nothing, without one running.
   */
  sendAfterHandoff(workspaceId: WorkspaceId, input: UserInput): Effect.Effect<boolean>;
  retrySwitch(workspaceId: WorkspaceId): Effect.Effect<Thread, NotFound | InvalidState>;
  cancelSwitch(workspaceId: WorkspaceId): Effect.Effect<void, NotFound | InvalidState>;
  /** Refuses a model change that would leave a role-bearing or spawned thread on an unadmitted agent. */
  checkModelChange(threadId: ThreadId, model: ModelRef): Effect.Effect<void, InvalidState>;
  /**
   * The user picked the thread's mode. Called before the pick applies, so the move out of a
   * reported `default` after an `auto` open (`modeAfterDowngrade`) never overrides it: that move is
   * for what the agent reports, not for the user's choice.
   */
  userChoseMode(threadId: ThreadId): Effect.Effect<void>;
  /**
   * ⌘⇧T on a closed thread: `create` makes it again with what of its place in a workspace
   * can come back, then an orchestrator claims its slot again and its `workers`, the ones its
   * close detached that are still in the workspace and nobody else's, are its own again. A worker
   * whose orchestrator still holds the slot is its worker again; one that can't be either comes
   * back in its workspace, as its orchestrator's close would have left it. `membership` is absent
   * for a thread that was in no workspace.
   */
  reopen<E>(
    stored: Thread,
    workers: ReadonlyArray<ClosedWorker>,
    create: (fields: ReopenFields) => Effect.Effect<Thread, E>,
  ): Effect.Effect<
    { readonly thread: Thread; readonly membership?: ReopenedMembership | undefined },
    E
  >;

  checkNewCharter(charter: OrchestratorCharter): Effect.Effect<void, InvalidState>;
  /**
   * The model and mode an orchestrator opens on here under `charter`, as `open` decides them for
   * a new one, with a `note` when the charter's own model can't run here and another stands in.
   * `InvalidState` when nothing here may orchestrate under the charter's gate.
   */
  orchestratorOpening(charter: OrchestratorCharter): Effect.Effect<
    {
      readonly model: ModelRef;
      readonly mode: PermissionMode;
      readonly note?: string | undefined;
    },
    InvalidState
  >;
  /**
   * Runs `write`, which stores a workspace that was made elsewhere, under the lock that reserves
   * workspace names, with the names taken here; then tells the windows the workspaces changed.
   */
  arrive<A, E>(write: (taken: ReadonlyArray<string>) => Effect.Effect<A, E>): Effect.Effect<A, E>;

  /** Installs the routines engine's admission (`RoutineAdmission`); a routine spawn refuses without it. */
  setRoutineAdmission(admit: RoutineAdmission): Effect.Effect<void>;
  /**
   * Installs what decides who is placed on a workers' machine (`worker-admission.ts`). Without
   * it no worker is made on one, and no thread on one is taken on.
   */
  setWorkerAdmission(admission: WorkerAdmissionHook): Effect.Effect<void>;
  /** How each of the workspace's routines' runs stand, by routine id, as its outbox keeps them. */
  routineStates(workspaceId: WorkspaceId): Effect.Effect<Readonly<Record<string, RoutineState>>>;
  /** Changes one routine's run state in the outbox, `undefined` dropping it; what was stored. */
  updateRoutineState(
    workspaceId: WorkspaceId,
    id: string,
    change: (state: RoutineState | undefined) => RoutineState | undefined,
  ): Effect.Effect<RoutineState | undefined>;
  /**
   * Stores the charter `compute` makes of the one standing, through the charter's one write path
   * (ids for routines, their run states pruned, the orchestrator told); `undefined` from `compute`
   * is a charter that moved under it.
   */
  editCharter(
    workspaceId: WorkspaceId,
    compute: (standing: OrchestratorCharter) => OrchestratorCharter | undefined,
  ): Effect.Effect<WorkspaceState, NotFound | InvalidState>;
  /**
   * Whose the workspace is, and the shared project it is part of (`WorkspaceShared`), as the
   * embedding app says: the one way either is set. The charter is held to the limits at once, and
   * takes a default where it still said what a new workspace or the last shared default says. An
   * older `version` than the one held changes nothing. The version held, and the fields narrowed.
   */
  setShared(
    workspaceId: WorkspaceId,
    given: { readonly owner: string; readonly shared: WorkspaceShared | null },
  ): Effect.Effect<
    { readonly applied: number | undefined; readonly narrowed: ReadonlyArray<string> },
    NotFound | InvalidState
  >;
  /** `undefined` unless the thread is its workspace's orchestrator right now. */
  authorityOf(threadId: ThreadId): Effect.Effect<Authority | undefined>;
  /**
   * The workspace whose memory the thread may read: the one it orchestrates, or, for a worker, the
   * one it reports into while its orchestrator still holds the slot. `undefined` for anyone else.
   */
  memoryReaderOf(threadId: ThreadId): Effect.Effect<WorkspaceId | undefined>;
  /**
   * Why `memoryReaderOf` gives the thread no memory, in words it can act on: it is no worker, its
   * workspace has no orchestrator open right now, or another thread holds the workspace.
   */
  memoryClosedReason(threadId: ThreadId): Effect.Effect<string>;
  /** The orchestrator's questions, kept in the store and written out to `questions.md`. */
  readonly memoryQuestions: MemoryQuestionsShape;
  /** The delegation rule for one call; reads only, since a gate may ask twice. */
  isDelegated(callerId: ThreadId, targetId: string): Effect.Effect<boolean>;
  /**
   * The caller is about to stop `targetId`'s running turn with `stop_thread`: when it is the
   * caller's own worker, that stop is sent a wrap-up turn (`wrapUpDue`) once it ends.
   */
  noteStop(callerId: ThreadId, targetId: ThreadId): Effect.Effect<void>;
  /** Resolves an active worker's current bound parent, regardless of autonomy, or refuses before approval. */
  resolveWorkerParent(callerId: ThreadId): Effect.Effect<
    {
      readonly threadId: ThreadId;
      readonly workspaceId: WorkspaceId;
    },
    AppToolError
  >;
  /** Message-only worker delegation to the bound parent or siblings, at every level of autonomy; reads only. */
  isWorkerSend(callerId: ThreadId, targetId: string): Effect.Effect<boolean>;
  /** Rechecks current worker relationships and the workspace's pauses before delivery. */
  checkWorkerMessage(callerId: ThreadId, targetId: ThreadId): Effect.Effect<void, AppToolError>;
  /**
   * `named` pinned before the approval check: a known project as its id, a repo Gram doesn't
   * know yet as its folder, with which repository is there (`identities`); a name that resolves to
   * nothing is refused. Reads only; a tool's `resolve`.
   */
  pinRepos(
    callerId: ThreadId,
    tool: string,
    named: ReadonlyArray<string>,
  ): Effect.Effect<
    {
      readonly pins: ReadonlyArray<string>;
      readonly identities: Readonly<Record<string, string>>;
    },
    AppToolError
  >;
  /** Refuses an incompatible joined-machine selection before the tool raises a card. */
  checkSpawnMachine(callerId: ThreadId, input: SpawnWorkerInput): Effect.Effect<void, AppToolError>;
  /** The model a spawn naming `model` (or none) would run on, resolved here. Reads only. */
  spawnModel(callerId: ThreadId, model: string | undefined): Effect.Effect<ModelRef, AppToolError>;
  /** Whether this spawn needs a card: a project outside the workspace, or one worker past the cap. Reads only. */
  spawnNeedsApproval(callerId: ThreadId, input: SpawnWorkerInput): Effect.Effect<boolean>;
  /** The card's text for such a spawn. */
  describeSpawn(callerId: ThreadId, input: SpawnWorkerInput): Effect.Effect<string>;
  /**
   * A worker for the orchestrator's brief; a low-priority one at a subscription limit is held
   * instead (`HeldSpawn`), and spawned when the limit resets or a turn on its agent goes through.
   */
  /**
   * `carded`, as the approval gate told the tool's handler: false marks the input `uncarded`, true
   * `carded`. `seatedInsteadOfPlanned`: the machine its sandbox seated it on instead of
   * `input.machine`, which had no room; `input` stays the one its card was made for.
   */
  spawnWorker(
    callerId: ThreadId,
    input: SpawnWorkerInput,
    carded?: boolean,
    seatedInsteadOfPlanned?: { readonly name: string; readonly placement: WorkerPlacement },
  ): Effect.Effect<SpawnedWorker | HeldSpawn | RouteOffer, AppToolError>;
  /**
   * The caller's workspace's worker brief footer (`briefFooterOf`), for `spawn_worker` to append
   * to the brief, and who wrote it; none without one, or for a thread that isn't the workspace's
   * orchestrator.
   */
  briefFooter(callerId: ThreadId): Effect.Effect<{
    readonly footer?: string | undefined;
    readonly shared?: BriefFooters["shared"];
    readonly writers: ReadonlyArray<WordsSource>;
  }>;
  /** Manage only held briefs belonging to the current orchestrator; serialised with releases. */
  manageHeldSpawn(
    callerId: ThreadId,
    input: { readonly id: string; readonly action: "cancel" | "retarget"; readonly model?: string },
  ): Effect.Effect<unknown, AppToolError>;
  /** The user starts a held brief now, without waiting for the reset; the worker made. */
  releaseHeldBrief(
    workspaceId: WorkspaceId,
    id: string,
  ): Effect.Effect<Thread, NotFound | InvalidState>;
  /** Whether `add_worker_repo` needs a card: only for a project outside the workspace. Reads only. */
  addRepoNeedsApproval(callerId: ThreadId, input: AddWorkerRepoInput): Effect.Effect<boolean>;
  describeAddRepo(callerId: ThreadId, input: AddWorkerRepoInput): Effect.Effect<string>;
  /** Gives one of the caller's workers a worktree in another repo, on its branch, and tells it. */
  addWorkerRepo(
    callerId: ThreadId,
    input: AddWorkerRepoInput,
  ): Effect.Effect<AddedWorkerRepo, AppToolError>;
  /**
   * The `full`-autonomy delegation of an outward action for one call (`fullAutonomyAllows`); reads
   * only, since a gate may ask twice, and anything that goes wrong answers `false`.
   */
  fullAutonomyAllows(callerId: ThreadId, targetId: string): Effect.Effect<boolean>;
  /**
   * Whether `callerId` restarts `targetId`'s session without a card: an orchestrator on its own
   * worker, unpaused, at every level of autonomy (`coordinationAllows`). Reads only.
   */
  coordinationAllows(callerId: ThreadId, targetId: string): Effect.Effect<boolean>;
  /** The ledger as `list_workers` shows it to the orchestrator, and the worker models it may name. */
  listWorkers(
    callerId: ThreadId,
    options: {
      readonly includeArchived?: boolean | undefined;
      readonly since?: number | undefined;
      /** Only workers in one of these states. */
      readonly states?: ReadonlyArray<WorkerState> | undefined;
      /** Only workers that count against the cap. */
      readonly live?: boolean | undefined;
    },
  ): Effect.Effect<
    Omit<OrchestratorLedger, "budget"> & {
      readonly budget: Omit<OrchestratorLedger["budget"], "limits"> & {
        readonly limits: readonly UsageWindow[];
      };
      readonly autonomy: Autonomy;
      readonly workerModels: ReadonlyArray<RosterEntry>;
      /**
       * The orchestrator's own slot, when it follows a tier: `tier:lead`, what this session runs
       * on, and why that isn't the tier's model when nothing here fills it.
       */
      readonly orchestratorModel?: {
        readonly follows: string;
        readonly runsOn: string;
        readonly unavailable?: string;
      };
      /** The running Gram app's version and build (`appLabelOf`), when known. */
      readonly app?: string;
      /**
       * The joined machines `spawn_worker`'s `machine` can name, when any is joined, each with
       * the unfinished workers of this orchestrator on it.
       */
      readonly machines?: ReadonlyArray<{
        readonly name: string;
        readonly online: boolean;
        readonly workers?: ReadonlyArray<ThreadId>;
      }>;
    },
    AppToolError
  >;
  /** `set_stage`: the orchestrator's stage for a feature or a group. Not a wake reason: it made it. */
  setStageAs(
    callerId: ThreadId,
    input: StageInput,
  ): Effect.Effect<
    { readonly feature?: string; readonly group?: string; readonly stage: WorkspaceStage },
    AppToolError
  >;
  /**
   * `suggest_next`: what the orchestrator has ready for the user to start, in place of what it had.
   * Not a wake reason: it made it.
   */
  suggestNextAs(
    callerId: ThreadId,
    items: ReadonlyArray<NextItem>,
  ): Effect.Effect<{ readonly ready: number }, AppToolError>;
  /** `set_group`. */
  setGroupAs(
    callerId: ThreadId,
    input: GroupInput,
  ): Effect.Effect<{ readonly feature: string; readonly group?: string }, AppToolError>;
  /**
   * `answer_worker`: answers a question one of the caller's workers is waiting on, which only
   * `full` autonomy allows, and records it for both transcripts. The caller emits the parts.
   */
  answerWorker(
    callerId: ThreadId,
    input: AnswerWorkerInput,
  ): Effect.Effect<WorkerAnswer, AppToolError>;
  /**
   * `ask_question`: a worker's own question, put in triage with its orchestrator (or straight to the
   * user while paused), with a `question` report that wakes the orchestrator. `undefined` when no
   * orchestrator is listening.
   */
  askQuestion(
    workerId: ThreadId,
    input: AskQuestionInput,
  ): Effect.Effect<WorkerQuestion | undefined, AppToolError>;
  /** `forward_question`: one of the caller's workers' questions in triage, to the user. */
  forwardQuestion(
    callerId: ThreadId,
    input: { readonly questionId: string; readonly context?: string | undefined },
  ): Effect.Effect<WorkerQuestion, AppToolError>;
  /**
   * `answer_worker` with a `questionId`: the orchestrator answers a question still in triage, citing
   * what settles it, and the worker is sent the answer at once. Again on one it answered, it changes
   * that answer (`revised`) and the worker is sent the new one; never an answer of the user's.
   */
  answerWorkerQuestion(
    callerId: ThreadId,
    input: { readonly questionId: string; readonly answer: string; readonly source: string },
  ): Effect.Effect<WorkerQuestion, AppToolError>;
  /**
   * `ask_question` with `withdraw`: the worker closes its own open question without an answer,
   * `superseded` by its newer one when `supersededBy` names it, `withdrawn` otherwise.
   */
  withdrawQuestion(
    workerId: ThreadId,
    input: {
      readonly questionId: string;
      readonly reason: string;
      readonly supersededBy?: string | undefined;
    },
  ): Effect.Effect<WorkerQuestion, AppToolError>;
  /**
   * `close_question` on a `WQ` id: the orchestrator closes one of its workers' open questions, in
   * triage or forwarded, without answering it; the worker is told. Also accepts its workspace's
   * orphan questions whose asking thread is missing or no longer a worker.
   */
  closeWorkerQuestion(
    callerId: ThreadId,
    input: { readonly questionId: string; readonly how: WithdrawnHow; readonly reason: string },
  ): Effect.Effect<WorkerQuestion, AppToolError>;
  /**
   * `record_user_answer`: the worker that asked an open question, or its orchestrator, records that
   * the user answered it in a message to the caller. The answer is that message, copied word for
   * word from the caller's transcript. On an answered question, a message written after its answer
   * changes it (`revised`).
   */
  recordUserAnswer(
    callerId: ThreadId,
    input: { readonly questionId: string },
  ): Effect.Effect<WorkerQuestion, AppToolError>;
  /**
   * The open questions `threadId` asked in `workspaceId`, withdrawn because its thread left:
   * archived, deleted, detached or moved. Never fails.
   */
  withdrawQuestionsOf(
    workspaceId: WorkspaceId,
    threadId: ThreadId,
    why: "archived" | "deleted" | "detached" | "moved",
  ): Effect.Effect<void>;
  /**
   * The questions `questionIds` name, for `userAnswers` on `tool`: each one of the caller's
   * workspace that the user closed with words of their own (an answer, or a dismissal's reason).
   * Refused for one that is open, was answered by an orchestrator or isn't on record.
   */
  userAnswers(
    callerId: ThreadId,
    tool: string,
    questionIds: ReadonlyArray<string>,
  ): Effect.Effect<
    {
      readonly answers: ReadonlyArray<WorkerQuestion>;
      /** Whose words the questions and the answers are. */
      readonly copied: ReadonlyArray<WordsSource>;
    },
    AppToolError
  >;
  /**
   * `workerQuestion.answer`: the user's answer, to the worker now and to the orchestrator's next
   * digest. A repeat of an answer the user already gave is taken as that answer, unless
   * `onlyIfOpen`: then it is refused, so the caller knows its answer is the one that closed it. With
   * `replaces`, it changes the answer given at `replaces.closedAt`, and is refused (`InvalidState`)
   * when the answer has changed since; the worker is sent the new one.
   */
  answerQuestionAsUser(
    input: AnswerWorkerQuestionInput,
    options?: { readonly onlyIfOpen?: boolean },
  ): Effect.Effect<WorkerQuestion, NotFound | InvalidState | ThreadNotFound | AgentUnavailable>;
  /** `workerQuestion.dismiss`: the user's dismissal, told to the worker and to the next digest. */
  dismissQuestionAsUser(
    input: DismissWorkerQuestionInput,
  ): Effect.Effect<WorkerQuestion, NotFound | InvalidState | ThreadNotFound | AgentUnavailable>;
  /**
   * Whether `callerId` is a worker its orchestrator still listens to, in a workspace at `full`
   * autonomy and not paused, so a merge of its own PR goes without a card (`workerMergesOwnAtFull`).
   * Whether the PR is its own is the caller's to check.
   */
  workerMergesOwn(callerId: ThreadId): Effect.Effect<boolean>;
  /**
   * `schedule_wake`: a wake the caller sets for itself, an orchestrator or a worker its orchestrator
   * still listens to. Kept in the workspace's outbox, so it survives a restart.
   */
  scheduleWake(
    callerId: ThreadId,
    input: WakeInput,
    elsewhere?: number,
  ): Effect.Effect<{ readonly id: string; readonly at: string }, AppToolError>;
  /** How many of `callerId`'s wakes its workspace's outbox holds, whatever its role now. */
  pendingWakesOf(callerId: ThreadId): Effect.Effect<number>;
  /**
   * Whether `callerId`'s wakes live in a workspace's outbox: it is an orchestrator, or a worker its
   * orchestrator still listens to. Every other thread's are its own (`wakes/thread-wakes.ts`).
   */
  keepsWakesOf(callerId: ThreadId): Effect.Effect<boolean>;
  /**
   * `cancel_wake`: drops one of the caller's own pending wakes from its workspace's outbox, or with
   * no id all of them, whether or not it still has the role it set them in.
   */
  cancelWake(
    callerId: ThreadId,
    id: string | undefined,
  ): Effect.Effect<{ readonly cancelled: number }, AppToolError>;
  /** Stores a worker's report and wakes its orchestrator; `undefined` when no orchestrator is listening. */
  recordReport(
    workerId: ThreadId,
    input: {
      readonly state: WorkerReportState;
      readonly summary: string;
      readonly evidence?: WorkerReport["evidence"] | undefined;
      readonly prUrl?: string | undefined;
      readonly interface?: string | undefined;
      readonly learned?: string | undefined;
      /** Gram's record of the required verify drivers, never the worker's input. */
      readonly verify?: WorkerReport["verify"] | undefined;
      /** Gram's line on the worker's shared files that hadn't arrived, never the worker's input. */
      readonly shared?: string | undefined;
    },
  ): Effect.Effect<WorkerReport | undefined>;
  /** The orchestrator → worker loop guard, in place of `checkSend` for a delegated send. */
  checkSend(callerId: ThreadId, targetId: ThreadId): Effect.Effect<void, AppToolError>;
  /** Counts a delegated send, for the ledger and the rate limit. */
  noteMessage(callerId: ThreadId, targetId: ThreadId): Effect.Effect<void>;
  /**
   * Runs a delegated `send` once per retry id (sender-scoped for workers): a retry gets the
   * first send's record back as `repeated` and sends nothing, and the id reused for another thread
   * or another message (`fingerprint`, from `sendFingerprint`) is refused.
   */
  sendOnce<A extends SentMessage, E>(
    callerId: ThreadId,
    clientRequestId: string,
    targetId: ThreadId,
    fingerprint: string,
    send: Effect.Effect<A, E>,
  ): Effect.Effect<A | RepeatedSend, E | AppToolError>;
  /** Refuses a delegated `set_thread_model` outside the charter's worker models. */
  checkWorkerModel(callerId: ThreadId, model: ModelRef): Effect.Effect<void, AppToolError>;

  /**
   * The server is about to stop for idleness: idle compactions waiting for their time go now
   * (docs/AGENTS_AND_FEATURES.md#idle-compaction). Answers how many threads are compacting.
   */
  readonly compactIdleBeforeStop: Effect.Effect<{ readonly compacting: number }>;

  /**
   * Puts one line in the workspace's next digest and schedules it, whatever the ledger diff says;
   * how an adopted dream tells the orchestrator to re-read its memory. Kept with the other
   * notes, so only the newest ten survive until a digest goes. `holds` is whose words the note
   * holds; left out, only Gram's own.
   */
  addNote(
    workspaceId: WorkspaceId,
    note: string,
    reason?: string,
    key?: string,
    holds?: ReadonlyArray<WordsSource>,
  ): Effect.Effect<void>;
  /**
   * Runs `effect` while no held brief of the workspace is being released or cancelled: every release
   * takes the brief out of the outbox and spawns it under this same lock, so inside it a brief is
   * either still held or its worker exists, never between. The routines engine reads a run's state
   * under it.
   */
  withHeldReleases<A, E, R>(
    workspaceId: WorkspaceId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R>;
  /**
   * Puts one line in the workspace's next digest without waking anyone: it goes whenever the next
   * digest does. How worktree cleanups are told, one line per pass rather than a notice a thread.
   */
  noteQuietly(
    workspaceId: WorkspaceId,
    note: string,
    tells: ReadonlyArray<TextKey>,
    holds?: ReadonlyArray<WordsSource>,
  ): Effect.Effect<void>;
  /**
   * Runs `effect` while the workspace exists and can't be removed: removal waits for it, and one
   * already done makes it `NotFound`. A dream's row and thread are made inside it, so a removal
   * either finds both and closes the thread, or leaves nothing for the dream to start in.
   */
  whileWorkspaceStays<A, E, R>(
    workspaceId: WorkspaceId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | NotFound, R>;
}

export type WorkspaceStage = NonNullable<WorkspaceState["stages"]>[string];
