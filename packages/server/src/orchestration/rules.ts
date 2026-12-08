import { dreamSupportFor, type OutwardGate, type ToolAudience } from "@gram/agents";
import {
  actionUrgency,
  moreUrgent,
  reportUrgency,
  stateUrgency,
  waitsOnSomeone,
  wakeOf,
  type Urgency,
} from "./wake-policy.ts";
import { actionEvidenceKey, actionEvidenceText } from "./action-evidence.ts";
import { workText } from "./work-text.ts";
import {
  AgentKind,
  type Autonomy,
  autonomyOf,
  type BackgroundTask,
  browserScope,
  type BrowserScope,
  browserUseAllowed,
  type CatalogueRow,
  checksOf,
  type ChecksRollup,
  ciFixOwnedPrs,
  ciFixPrKey,
  closestName,
  codexSurfaces,
  type CodexSurfaces,
  connectorSetOf,
  DEPENDENCY_DRAG_CONFLICT_MIN,
  DEPENDENCY_DRAG_ROUNDS,
  type DigestChange,
  type DigestReport,
  type DigestVariant,
  type DigestWakeAlso,
  FEATURE_PLAN_MAX_STAGES,
  FEATURE_STAGE_MAX,
  FEATURE_STAGE_NOTE_MAX,
  type FeatureGroup,
  type FeatureGroupLedgerEntry,
  type FeatureLedgerEntry,
  type FeatureStage,
  featureState,
  FINISHED_STATES,
  inlineText,
  ledgerPrsOf,
  listedRow,
  type ModelRef,
  modelRefOf,
  narrowAllowlist,
  orchestrationMode,
  orchestratorBrowserOn,
  type OrchestratorCharter,
  type PauseReason,
  type PermissionMode,
  type ProjectId,
  type PrRef,
  prRefText,
  type PrStatus,
  type PrWakeEvent,
  PrWakeEvent as PrWakeEvents,
  type PrWakeFired,
  prWakeWhen,
  type PrWatchSeen,
  requiredChecksOf,
  resolveModel,
  type RosterModel,
  rosterName,
  type Settings,
  type SpawnedBy,
  stageHasRemainingSteps,
  type StoredWakeCondition,
  type Thread,
  ThreadId,
  type ThreadRole,
  type ThreadStatus,
  USER_AWAY_AFTER_MINUTES,
  USER_HOLD_IDLE_MS,
  USER_IN_CONVERSATION_MINUTES,
  WAKE_MAX_MINUTES,
  wakeConditionWhen,
  workerBrowserOn,
  type WorkerError,
  workerFallback,
  workerHasOngoingWork,
  type WorkerReport,
  type WorkerReportState,
  type WorkerState,
  type WorkspaceId,
  isSpendCap,
  type PendingRequest,
} from "@gram/contracts";
import { createHash } from "node:crypto";
import { SENDS_PER_MINUTE, WINDOW_MS as SEND_WINDOW_MS } from "../app-tools/loop-guard.ts";
import { AGENT_NAMES } from "../runtime/agent-names.ts";
import {
  type GateNeed,
  gateNeeds,
  type GateNeedsInput,
  holdsNoGate,
  needsFullReason,
} from "./gate-needs.ts";
import { ROLE_AGENTS } from "./role-agents.ts";

export { gateNeeds } from "./gate-needs.ts";

/** The parts a thread can play in orchestration. A worker has no `Thread.role`: it is any thread with `spawnedBy`. */
export type OrchestrationRole = ThreadRole | "worker";

/**
 * Codex and Claude Code take executable orchestration roles; Antigravity, Grok Build and OpenCode
 * the worker role; and the agents a deployment adds (`ROLE_AGENTS`) the orchestrator's too. Claude
 * uses its outward hook and strict Dream file bridge. Codex requires an isolated gateway home for
 * outward approval enforcement; its Dreams use guided native permissions rather than a file-only
 * guarantee. Antigravity, Grok Build and OpenCode hold no outward gate (`holdsNoGate`), so they
 * work only where none applies: at Full autonomy, with no decision hook on (`workerModelVerdict`,
 * and `gatedRoleRefusal` at every session open). Antigravity and Grok Build run on a config folder
 * of Gram's own, reset at each start, so no grant or rule from one session reaches the next:
 * Grok's cards offer no grant past its session (`GROK_CAPABILITIES.approvalScopes`). OpenCode
 * runs on the person's own config, as Claude Code does. Server app-tool approval, thread audience,
 * ownership and confirmed system delivery remain authoritative.
 */
export const ADMITTED: Readonly<Record<OrchestrationRole, ReadonlyArray<AgentKind>>> = {
  orchestrator: ["claude", "codex", ...ROLE_AGENTS],
  worker: ["claude", "codex", "antigravity", "grok", "opencode"],
  dream: AgentKind.literals.filter((agent) => {
    const mode = dreamSupportFor(agent, { kind: "implementation" }).mode;
    return mode === "confined" || mode === "guided";
  }),
};

/**
 * Whether a thread of `kind` opened in `auto` gets its harness's own Auto, where the agent's
 * classifier decides and the user is asked only when it can't. Claude Code's is its auto mode.
 * Codex's is its automatic approvals reviewer (`approvalsReviewer: "auto_review"`), which only an
 * ungated session on a CLI that has it gets (`autoReviewReady`): under the outward gate the reviewer
 * would answer a push in the user's place. Nor does a gateway profile's (`gateway`), where nobody has
 * checked that the reviewer's own model resolves; if it didn't, every request would be denied.
 * Anywhere else Codex's `auto` would be its sandboxed on-request policy, where every network need
 * is a card. OpenCode has no Auto at all: its `auto` asks before every act, as its `default` does.
 */
export const hasAuto = (
  kind: AgentKind,
  input: {
    readonly gate: OutwardGate | undefined;
    readonly autoReviewReady: boolean;
    readonly gateway?: boolean;
  },
): boolean =>
  kind !== "opencode" &&
  (kind !== "codex" ||
    (input.gate === undefined && input.autoReviewReady && input.gateway !== true));

const DREAM_NEEDS_NO_GATE: ReadonlyArray<AgentKind> = [];

/** Whether threads of this agent kind may take the role. */
export const admittedForRole = (kind: AgentKind, role: OrchestrationRole): boolean =>
  ADMITTED[role].includes(kind);

/** What the authority rules read off a thread; a `Thread` fits. */
export interface RuleThread {
  readonly id: ThreadId;
  readonly role?: ThreadRole | undefined;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly spawnedBy?: SpawnedBy | undefined;
  readonly model: { readonly agent: AgentKind };
}

/** What the authority rules read off a workspace; a `Workspace` fits. */
export interface RuleWorkspace {
  readonly id: WorkspaceId;
  readonly orchestratorThreadId?: ThreadId | undefined;
}

/**
 * Whether the thread is its workspace's orchestrator right now. Every condition holds at
 * once or there is none: the thread carries the role, the workspace is the thread's own, the
 * workspace's slot names the thread, and its agent kind is admitted. Asked on every call, so a
 * stale role outside the slot is inert.
 */
export const hasAuthority = (input: {
  readonly thread: RuleThread;
  readonly workspace: RuleWorkspace | undefined;
}): boolean => {
  const { thread, workspace } = input;
  return (
    workspace !== undefined &&
    thread.role === "orchestrator" &&
    thread.workspaceId === workspace.id &&
    workspace.orchestratorThreadId === thread.id &&
    admittedForRole(thread.model.agent, "orchestrator")
  );
};

/**
 * The delegation rule: a cross-thread action needs no approval card only when the caller
 * has authority and the target is a worker it spawned itself. Every other thread, another
 * orchestrator's workers included, stays behind the card.
 */
export const isDelegated = (input: {
  readonly caller: RuleThread;
  readonly target: RuleThread;
  readonly workspace: RuleWorkspace | undefined;
}): boolean =>
  input.target.id !== input.caller.id &&
  input.target.spawnedBy?.threadId === input.caller.id &&
  hasAuthority({ thread: input.caller, workspace: input.workspace });

/**
 * Which app tools a thread's sessions are bound with. An orchestrator's only with authority; a
 * worker's (`report`) for any spawned thread of an admitted kind, whether or not its orchestrator
 * is still there to listen.
 */
export const toolAudience = (input: {
  readonly thread: RuleThread;
  readonly workspace?: RuleWorkspace | undefined;
}): ToolAudience => {
  const { thread, workspace } = input;
  if (hasAuthority({ thread, workspace })) return "orchestrator";
  if (thread.spawnedBy !== undefined && admittedForRole(thread.model.agent, "worker"))
    return "worker";
  return "plain";
};

/** What a level of autonomy leaves the outward gate asking about; `full` asks about nothing. */
export const gateOfAutonomy = (autonomy: Autonomy): OutwardGate | undefined =>
  autonomy === "supervised" ? "all" : autonomy === "publish" ? "irreversible" : undefined;

/**
 * The outward gate a thread's sessions open with. A plain thread has none. An orchestrator in its slot and a worker whose spawner holds its
 * workspace's slot get their workspace's level. Everything else that still carries a mark keeps the
 * strictest gate for as long as it does: a dream whatever the autonomy, since it reads transcripts
 * nobody vetted (`DREAM_NEEDS_NO_GATE` excepted), and a role outside its slot, a worker whose workspace can't be found or whose
 * spawner isn't its orchestrator, and a kind that isn't admitted, since no charter speaks for them.
 */
export const outwardGateFor = (input: {
  readonly thread: RuleThread;
  readonly workspace: RuleWorkspace | undefined;
  /** The workspace's charter; absent with the workspace. */
  readonly charter: Pick<OrchestratorCharter, "autonomy"> | undefined;
}): OutwardGate | undefined => {
  const { thread, workspace, charter } = input;
  if (thread.role === undefined && thread.spawnedBy === undefined) return undefined;
  if (thread.role === "dream") {
    return (dreamSupportFor(thread.model.agent, { kind: "implementation" }).mode === "guided" ||
      DREAM_NEEDS_NO_GATE.includes(thread.model.agent)) &&
      admittedForRole(thread.model.agent, "dream")
      ? undefined
      : "all";
  }
  if (workspace === undefined || charter === undefined) return "all";
  const level = gateOfAutonomy(autonomyOf(charter));
  if (hasAuthority({ thread, workspace })) return level;
  const ownWorker =
    thread.role === undefined &&
    thread.spawnedBy !== undefined &&
    thread.workspaceId === workspace.id &&
    workspace.orchestratorThreadId === thread.spawnedBy.threadId &&
    admittedForRole(thread.model.agent, "worker");
  return ownWorker ? level : "all";
};

/**
 * The MCP lists a thread's sessions open with (the charter's connector set). A worker gets
 * its workspace's set. An orchestrator that lists its own connectors (`orchestrated`, from
 * Settings → Workspaces) gets that list narrowed by its workspace's set: a denylist goes beside
 * it, an allowlist keeps what both lists let in (`narrowAllowlist`). One that lists none gets the
 * set as a worker does, and on Claude none of the user's servers where its session would have no
 * tool search to defer their schemas (`mcpNoneWithoutToolSearch`). Any other audience gets
 * neither.
 */
export const mcpListsFor = (input: {
  readonly audience: ToolAudience;
  /**
   * `orchestratorConnectors(settings)` for a Claude orchestrator, empty when the user lists none.
   * Absent for another kind, which has always kept its own connectors, and for every worker.
   */
  readonly orchestrated: ReadonlyArray<string> | undefined;
  readonly charter: Pick<OrchestratorCharter, "connectors"> | undefined;
}): {
  readonly mcpAllowlist?: ReadonlyArray<string>;
  readonly mcpDenylist?: ReadonlyArray<string>;
  readonly mcpNoneWithoutToolSearch?: boolean;
} => {
  const set = input.charter === undefined ? undefined : connectorSetOf(input.charter);
  const deny =
    set !== undefined && "deny" in set && set.deny.length > 0 ? { mcpDenylist: set.deny } : {};
  if (input.audience === "plain") return {};
  const own = input.audience === "orchestrator" ? input.orchestrated : undefined;
  if (own !== undefined && own.length > 0) {
    return {
      mcpAllowlist: set !== undefined && "allow" in set ? narrowAllowlist(own, set.allow) : own,
      ...deny,
    };
  }
  const lean = own === undefined ? {} : { mcpNoneWithoutToolSearch: true };
  if (set === undefined) return lean;
  return "allow" in set ? { mcpAllowlist: set.allow, ...lean } : { ...deny, ...lean };
};

/**
 * Whether a workspace's connector set leaves any server out. An OpenCode session loads the MCP
 * servers of the person's own OpenCode config, which no list of Gram's can narrow, so a worker on
 * it can't be held to such a set and isn't started under one (`openCodeUnderConnectorSet`).
 */
export const narrowsConnectors = (charter: Pick<OrchestratorCharter, "connectors">): boolean => {
  const set = connectorSetOf(charter);
  return set !== undefined && ("allow" in set || set.deny.length > 0);
};

/** Why a worker on `agent` can't run under a connector set that narrows, as a line ending in its fix. */
export const openCodeUnderConnectorSet = (
  agent: AgentKind,
  narrowed: boolean,
): string | undefined =>
  agent === "opencode" && narrowed
    ? "OpenCode loads the MCP servers of your own OpenCode config, which this workspace's Connectors list can't narrow; clear that list in Settings → Workspaces, or choose another agent"
    : undefined;

/**
 * What an orchestrator does to a worker it spawned itself without a card, at every level of
 * autonomy, because it moves nothing off the machine: restarting its session. It is `isDelegated`,
 * and a pause takes it away like everything else an orchestrator does on its own.
 */
export const coordinationAllows = (input: {
  readonly caller: RuleThread;
  readonly target: RuleThread;
  readonly workspace: RuleWorkspace | undefined;
  readonly paused?: boolean | undefined;
}): boolean => input.workspace !== undefined && input.paused !== true && isDelegated(input);

/**
 * The one delegation of an *outward* action: at `full` autonomy an orchestrator with
 * authority acts on a worker it spawned itself without a card. It is `isDelegated` and the level,
 * and a pause takes it away like everything else an orchestrator does on its own. Asked for a tool
 * whose definition names this delegation (`delegatedAtFullAutonomy`), never for outward tools at
 * large, so merging by any other route, closing, deleting and every other thread stay cards.
 */
export const fullAutonomyAllows = (input: {
  readonly caller: RuleThread;
  readonly target: RuleThread;
  readonly workspace: RuleWorkspace | undefined;
  readonly charter: Pick<OrchestratorCharter, "autonomy"> | undefined;
  readonly paused?: boolean | undefined;
}): boolean =>
  input.charter !== undefined &&
  input.paused !== true &&
  autonomyOf(input.charter) === "full" &&
  isDelegated(input);

/**
 * Whether a worker's review writes on its own PR (`OWN_PR_REVIEW_TOOLS`) follow its permission
 * mode, as a plain thread's do: only for its orchestrator's own worker, at a level that leaves PR
 * work free (`publish`, `full`). A worker the charter doesn't speak for, or one at
 * `supervised`, is asked on every call. A pause doesn't count: it stops the orchestrator, not the
 * worker's own PR.
 */
export const workerOwnPrFollowsMode = (input: {
  readonly thread: RuleThread;
  readonly workspace: RuleWorkspace | undefined;
  readonly charter: Pick<OrchestratorCharter, "autonomy"> | undefined;
}): boolean =>
  input.thread.role === undefined &&
  input.thread.spawnedBy !== undefined &&
  toolAudience(input) === "worker" &&
  input.workspace !== undefined &&
  input.charter !== undefined &&
  outwardGateFor(input) !== "all";

/**
 * Whether a worker merges its own PR without a card (`merge_when_ready`, `set_auto_merge`): its PR
 * work follows its mode (`workerOwnPrFollowsMode`), the workspace's autonomy is `full`, and it
 * isn't paused. At any lower level a merge is the user's.
 */
export const workerMergesOwnAtFull = (
  input: Parameters<typeof workerOwnPrFollowsMode>[0] & { readonly paused?: boolean | undefined },
): boolean =>
  workerOwnPrFollowsMode(input) &&
  input.charter !== undefined &&
  autonomyOf(input.charter) === "full" &&
  input.paused !== true;

/**
 * Whether full auto still delegates `target`'s merges to `callerId`, decided over facts one
 * transaction read: the caller's thread and `target`'s workspace state. The same rule as the
 * service's `workerMergesOwn` (a worker on its own PR, in the workspace its orchestrator listens to)
 * and `fullAutonomyAllows` (an orchestrator on its worker's), so an arming write or a launch
 * reservation commits only while the delegation stands, never on a verdict read before it. A
 * missing caller, workspace or charter is a no.
 */
export const mergeDelegationStands = (input: {
  readonly callerId: ThreadId;
  readonly caller: RuleThread | undefined;
  readonly target: RuleThread;
  readonly state:
    | {
        readonly workspace: RuleWorkspace;
        readonly charter: Pick<OrchestratorCharter, "autonomy"> | undefined;
        readonly paused?: unknown;
        readonly pausedFeatures?: ReadonlyArray<string> | undefined;
      }
    | undefined;
}): boolean => {
  const { callerId, caller, target, state } = input;
  if (caller === undefined || caller.id !== callerId || state === undefined) return false;
  const feature = target.spawnedBy?.feature;
  const paused =
    state.paused !== undefined ||
    (feature !== undefined && state.pausedFeatures?.includes(feature) === true);
  if (callerId === target.id) {
    if (
      target.spawnedBy === undefined ||
      state.workspace.orchestratorThreadId !== target.spawnedBy.threadId
    )
      return false;
    return workerMergesOwnAtFull({
      thread: target,
      workspace: state.workspace,
      charter: state.charter,
      paused,
    });
  }
  if (caller.workspaceId !== target.workspaceId) return false;
  return fullAutonomyAllows({
    caller,
    target,
    workspace: state.workspace,
    charter: state.charter,
    paused,
  });
};

/** The mode a worker is spawned in: the charter's when it names one, else what orchestration starts in. */
export const startMode = (
  settings: Settings,
  charter: Pick<OrchestratorCharter, "workerMode">,
): PermissionMode => charter.workerMode ?? orchestrationMode(settings);

/**
 * The mode an orchestrator or worker of `kind` starts in. One whose kind has no Auto here
 * (`hasAuto`, which `auto` says: Claude, and Codex only where the caller found it) starts where
 * `modeAfterDowngrade` would have moved it, in `bypassPermissions`, in which its gate still asks: a
 * thread nobody watches that stops at every edit is no use. So does a charter's `auto`, which a new
 * workspace's names. Any other mode the charter names for workers stands, and an orchestrator is
 * given no charter to read one from.
 */
export const startModeFor = (
  kind: AgentKind,
  settings: Settings,
  charter: Pick<OrchestratorCharter, "workerMode"> = {},
  auto: boolean = kind !== "codex" && kind !== "opencode",
): PermissionMode => {
  const mode = startMode(settings, charter);
  return !auto && mode === "auto" ? "bypassPermissions" : mode;
};

/** A worker model as the orchestrator names it: `agent:model`. */
export const workerModelLabel = (model: Pick<ModelRef, "agent" | "model">): string =>
  `${model.agent}:${model.model}`;

export type WorkerModelMatch =
  | {
      readonly ok: true;
      readonly model: ModelRef;
      /** How the entry it runs on is named (`rosterName`), for a brief held to spawn later. */
      readonly name: string;
      /** The entry follows a tier, so an effort asked of it stops at high. */
      readonly follows: boolean;
      /** Set when the entry named, or the default, is unavailable and another stood in for it. */
      readonly instead?: { readonly of: string; readonly why: string } | undefined;
    }
  | { readonly ok: false; readonly why: "unknown" | "ambiguous" }
  | { readonly ok: false; readonly why: "unavailable"; readonly reasons: string };

/** Why each of a roster's entries can't be spawned on here, by index; an entry left out can. */
export type RosterUnavailable = ReadonlyMap<number, string>;

/**
 * Each agent's own model catalogue here (`models.list` with the user's custom models), for the
 * roster's entries on no gateway profile; an agent that couldn't list its models is left out.
 */
export type RosterCatalogue = ReadonlyMap<AgentKind, ReadonlyArray<CatalogueRow>>;

const catalogueRowOf = (
  entry: Pick<ModelRef, "agent" | "model" | "profileId">,
  catalogue: RosterCatalogue | undefined,
): CatalogueRow | undefined =>
  entry.profileId === undefined ? listedRow(catalogue?.get(entry.agent), entry.model) : undefined;

const plain = (text: string) => text.toLowerCase().replace(/\s+/g, "");

/**
 * The name the picker shows for an entry's model ("Fable 5.2"), when its catalogue has a row for
 * it whose name says more than the id does.
 */
export const workerModelDisplayName = (
  entry: Pick<ModelRef, "agent" | "model" | "profileId">,
  catalogue: RosterCatalogue | undefined,
): string | undefined => {
  const name = catalogueRowOf(entry, catalogue)?.displayName.trim();
  return name === undefined || name === "" || plain(name) === plain(entry.model) ? undefined : name;
};

/**
 * Roster entries as a refusal lists them, each with the name the picker shows its model by:
 * `claude:claude-fable-5-2 (Fable 5.2), claude:opus (Opus 5.5)`.
 */
export const rosterNames = (
  allowed: ReadonlyArray<RosterModel>,
  catalogue?: RosterCatalogue,
): string =>
  allowed
    .map((each) => {
      const shown = workerModelDisplayName(each, catalogue);
      return `${rosterName(each)}${shown === undefined ? "" : ` (${shown})`}`;
    })
    .join(", ");

/**
 * The roster entry `named` most likely meant, for a refusal's "did you mean": by its name, its
 * model id, or the name the picker shows it by, with or without an `agent:` in front.
 */
export const closestWorkerModel = (
  allowed: ReadonlyArray<RosterModel>,
  named: string,
  catalogue?: RosterCatalogue,
): string | undefined => {
  const prefixed = /^(claude|codex):(.*)$/i.exec(named.trim());
  const agent = prefixed?.[1]?.toLowerCase();
  const candidates = allowed
    .filter((each) => agent === undefined || each.agent === agent)
    .map((each) => {
      const row = catalogueRowOf(each, catalogue);
      return {
        value: rosterName(each),
        words:
          each.tier !== undefined
            ? [rosterName(each)]
            : [each.model, ...(row === undefined ? [] : [row.id, row.displayName])],
      };
    });
  return closestName(candidates, prefixed?.[2] ?? named);
};

const defaultWorkerModel = (allowed: ReadonlyArray<RosterModel>): RosterModel | undefined =>
  allowed.find((each) => each.default === true);

/** The entry a worker gets with nothing named: the one marked default, else the orchestrator's own, else the first. */
export const fallbackOf = (
  allowed: ReadonlyArray<RosterModel>,
  own: Pick<ModelRef, "agent" | "model">,
): RosterModel | undefined => workerFallback(allowed, own);

const byCatalogue = (
  allowed: ReadonlyArray<RosterModel>,
  wanted: string,
  catalogue: RosterCatalogue | undefined,
): ReadonlyArray<RosterModel> => {
  if (catalogue === undefined) return [];
  const prefixed = /^([a-z]+):(.+)$/i.exec(wanted);
  const prefix = prefixed?.[1]?.toLowerCase();
  const agent = AgentKind.literals.find((kind) => kind === prefix);
  const scoped = agent !== undefined && catalogue.has(agent);
  const asked = scoped ? prefixed![2]! : wanted;
  return allowed.filter((each) => {
    if (scoped && each.agent !== agent) return false;
    const row = catalogueRowOf(each, catalogue);
    if (row === undefined) return false;
    const found = resolveModel(catalogue.get(each.agent), asked);
    return found.ok && found.row.id === row.id;
  });
};

/**
 * `spawn_worker.model` against the models a charter allows. A bare id is tried first, since a
 * model id may itself hold a colon, and must then name one entry only; otherwise an entry's name
 * (`rosterName`: `agent:model`, or `tier:<tier>` for one that follows a tier), else `agent:model`
 * of what an entry runs on here, else what the agent's model catalogue (`catalogue`) says is the
 * same model: an alias, a pinned id or the picker's name for it (`byCatalogue`). Several entries that run on the very same model and effort are
 * one choice; ones that differ are ambiguous. With nothing named it is the entry the user marked the default,
 * else the one matching the orchestrator's own model, else the first. An entry that is unavailable
 * here (`unavailable`) is stood in for by that same choice among the available ones, so a roster
 * naming a model that isn't set up doesn't stop spawning. The entry comes back whole, so its
 * profile and effort come with it, and without the user's note about it.
 */
export const matchWorkerModel = (
  allowed: ReadonlyArray<RosterModel>,
  named: string | undefined,
  own: Pick<ModelRef, "agent" | "model">,
  unavailable: RosterUnavailable = new Map(),
  catalogue?: RosterCatalogue,
): WorkerModelMatch => {
  let picked: RosterModel | undefined;
  if (named === undefined) {
    picked = fallbackOf(allowed, own);
  } else {
    const wanted = named.trim();
    const bare = allowed.filter((each) => each.model === wanted);
    const byName = allowed.filter((each) => rosterName(each) === wanted.toLowerCase());
    const byLabel = allowed.filter((each) => workerModelLabel(each) === wanted);
    const found =
      bare.length > 0
        ? bare
        : byName.length > 0
          ? byName
          : byLabel.length > 0
            ? byLabel
            : byCatalogue(allowed, wanted, catalogue);
    const first = found[0];
    if (
      first !== undefined &&
      found.some(
        (each) =>
          JSON.stringify(modelRefOf(each)) !== JSON.stringify(modelRefOf(first)) ||
          (each.tier === undefined) !== (first.tier === undefined),
      )
    ) {
      return { ok: false, why: "ambiguous" };
    }
    picked = first;
  }
  if (picked === undefined) return { ok: false, why: "unknown" };
  const why = unavailable.get(allowed.indexOf(picked));
  if (why === undefined)
    return {
      ok: true,
      model: modelRefOf(picked),
      name: rosterName(picked),
      follows: picked.tier !== undefined,
    };
  const usable = allowed.filter((_, index) => !unavailable.has(index));
  const instead = fallbackOf(usable, own);
  if (instead === undefined) {
    return {
      ok: false,
      why: "unavailable",
      reasons: allowed
        .map((each, index) => `${rosterName(each)}: ${unavailable.get(index)}`)
        .join("; "),
    };
  }
  return {
    ok: true,
    model: modelRefOf(instead),
    name: rosterName(instead),
    follows: instead.tier !== undefined,
    instead: { of: rosterName(picked), why },
  };
};

interface RosterProfile {
  readonly id: string;
  readonly keyRef: string;
  readonly default?: boolean | undefined;
  readonly models: ReadonlyArray<{ readonly id: string }>;
}

/** What a roster entry is checked against, beside the entry itself. */
export interface RosterContext {
  readonly profiles: ReadonlyArray<RosterProfile>;
  /** What the harness lists on its own login, with no gateway; `undefined` when it listed none. */
  readonly ownModels?: ReadonlyArray<string> | undefined;
  /** The user's custom model ids for the entry's agent, which every list of it offers too. */
  readonly customModels?: ReadonlyArray<string> | undefined;
  /**
   * Whether the workspace asks before anything (its autonomy isn't `full`): native Codex also
   * needs a prepared Gram-owned home, checked through the adapter.
   */
  readonly gated?: boolean | undefined;
  /** The adapter can prepare a native login home with Gram's prompt rules. */
  readonly gateReady?: boolean | undefined;
  /** The workspace's connector set leaves servers out (`narrowsConnectors`). */
  readonly connectorsNarrowed?: boolean | undefined;
}

const isGatewayKind = (agent: AgentKind): boolean => agent === "codex";

const needsGateway = (agent: AgentKind, context: RosterContext): boolean =>
  agent === "codex" && context.gated === true && context.gateReady !== true;

const lists = (profile: RosterProfile, id: string, custom: ReadonlyArray<string>): boolean =>
  profile.models.some((each) => each.id === id) || custom.includes(id);

/**
 * Why a worker model can't be spawned on here, as one line ending in its fix; `undefined` when it
 * can. An entry on a gateway profile needs the profile, with a key,
 * and listing its model when the profile lists any. A Codex entry on none runs on the
 * harness's own login, so it needs the harness to list the model: a gateway model such as GPT Sol
 * isn't one of them.
 */
export const workerModelUnavailable = (
  input: { readonly model: Pick<ModelRef, "agent" | "model" | "profileId"> } & RosterContext,
): string | undefined => {
  const { model } = input;
  if (!admittedForRole(model.agent, "worker"))
    return `${kindName(model.agent)} can't run as a worker; choose another agent in Settings → Workspaces`;
  const unheld = openCodeUnderConnectorSet(model.agent, input.connectorsNarrowed === true);
  if (unheld !== undefined) return unheld;
  if (model.profileId !== undefined) {
    const profile = input.profiles.find((each) => each.id === model.profileId);
    if (profile === undefined) {
      return "its gateway profile is gone; pick another for it in Settings → Workspaces";
    }
    if (profile.keyRef === "") {
      return "its gateway profile has no key; add a gateway key in Settings → Gateways";
    }
    return profile.models.length > 0 && !lists(profile, model.model, input.customModels ?? [])
      ? `its gateway profile doesn't offer ${model.model}; pick one that does in Settings → Workspaces`
      : undefined;
  }
  if (!isGatewayKind(model.agent)) return undefined;
  if (needsGateway(model.agent, input)) {
    return `local Codex cannot prepare Gram's native approval home; check codex login and the Gram data directory, or select a prepared gateway home`;
  }
  if (input.ownModels?.includes(model.model) === true) return undefined;
  if (input.ownModels === undefined) {
    return `${kindName(model.agent)} couldn't list local models; install its CLI, sign in locally, then retry models in Settings → Agents`;
  }
  return `${kindName(model.agent)} does not list ${model.model} on your local account; choose a listed model in Settings → Workspaces`;
};

/** One worker model as `list_workers` shows it: how to name it, and what the user said it is for. */
export interface RosterEntry {
  /** How to name it to `spawn_worker` (`rosterName`). */
  readonly model: string;
  /** The name the model picker shows its model by ("Fable 5.2"), when it says more than the id. */
  readonly displayName?: string | undefined;
  /** For one that follows a tier, what it runs on here: `codex:gpt-6.1-sol · medium`. */
  readonly runsOn?: string | undefined;
  readonly useFor?: string | undefined;
  readonly default?: true | undefined;
  /** Why it can't be spawned on here; a spawn on it gets the default instead. */
  readonly unavailable?: string | undefined;
}

/**
 * The charter's worker models as the orchestrator reads them. A note is the user's free text, so
 * it is put on one line; only the first entry marked default is called one, as only it is used.
 */
export const rosterOf = (
  allowed: ReadonlyArray<RosterModel>,
  unavailable: RosterUnavailable = new Map(),
  catalogue?: RosterCatalogue,
): ReadonlyArray<RosterEntry> => {
  const fallback = defaultWorkerModel(allowed);
  return allowed.map((each, index) => {
    const note = each.useFor?.replace(/\s+/g, " ").trim() ?? "";
    const why = unavailable.get(index);
    const shown = each.tier === undefined ? workerModelDisplayName(each, catalogue) : undefined;
    return {
      model: rosterName(each),
      ...(shown === undefined ? {} : { displayName: shown }),
      ...(each.tier === undefined
        ? {}
        : {
            runsOn: [
              workerModelLabel(each),
              ...(each.variant === undefined ? [] : [each.variant]),
            ].join(" · "),
          }),
      ...(note === "" ? {} : { useFor: note }),
      ...(each === fallback ? { default: true as const } : {}),
      ...(why === undefined ? {} : { unavailable: why }),
    };
  });
};

/**
 * A roster entry as a line of prose: `codex:gpt-6-sol (default): reviews, audits`, or for one that
 * follows a tier `tier:scoped → codex:gpt-6.1-sol · medium (default): …`.
 */
export const rosterLine = (entry: RosterEntry): string =>
  `${entry.model}${entry.displayName === undefined ? "" : ` (${entry.displayName})`}${entry.runsOn === undefined ? "" : ` → ${entry.runsOn}`}${entry.default === true ? " (default)" : ""}${
    entry.useFor === undefined ? "" : `: ${entry.useFor}`
  }${entry.unavailable === undefined ? "" : ` [unavailable: ${entry.unavailable}]`}`;

/** The roster as a charter line and an indented line per model, for the boot digest and a change note. */
export const rosterText = (
  lead: string,
  allowed: ReadonlyArray<RosterModel>,
  unavailable: RosterUnavailable = new Map(),
  catalogue?: RosterCatalogue,
): string =>
  [
    lead,
    ...rosterOf(allowed, unavailable, catalogue).map((entry) => `  - ${rosterLine(entry)}`),
  ].join("\n");

/** An agent kind as prose names it. */
export const kindName = (kind: AgentKind): string =>
  kind === "claude" ? "Claude" : kind === "codex" ? "Codex" : (AGENT_NAMES[kind] ?? kind);

export type WorkerModelVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "not_admitted"; readonly reason: string };

/** Why a thread of `kind` can't run under a gate. */
export const gateNeedsReason = (needs: GateNeed, kind: AgentKind, mode: PermissionMode): string => {
  if (needs === "harness") {
    return `${AGENT_NAMES[kind]} cannot enforce Gram's outward approval gate for actions through external connectors. Choose a harness that supports the outward gate.`;
  }
  return needs === "home"
    ? `${kindName(kind)} cannot prepare Gram's native approval home. Check codex login and the Gram data directory, or select a prepared gateway home.`
    : `In ${mode} mode ${kindName(kind)} can't ask before a push.`;
};

/**
 * Whether a worker may be started on, or moved to, `model`. Its kind must be admitted, and
 * under a gate it must have what `gateNeeds` asks. At `full` autonomy there is no gate, so nothing
 * more applies, unless the decision hook is on: a harness that holds no gate is refused under it.
 */
export const workerModelVerdict = (
  input: Omit<GateNeedsInput, "gate"> & {
    readonly autonomy: Autonomy;
    /** The decision hook is on: every session it opens is gated (`gatedRoleRefusal`). */
    readonly hooked?: boolean | undefined;
    /** The workspace's connector set leaves servers out (`narrowsConnectors`). */
    readonly connectorsNarrowed?: boolean | undefined;
  },
): WorkerModelVerdict => {
  const { model, autonomy } = input;
  if (!admittedForRole(model.agent, "worker")) {
    return {
      ok: false,
      code: "not_admitted",
      reason: `${kindName(model.agent)} threads can't be workers yet.`,
    };
  }
  const unheld = openCodeUnderConnectorSet(model.agent, input.connectorsNarrowed === true);
  if (unheld !== undefined) return { ok: false, code: "not_admitted", reason: `${unheld}.` };
  const hooked = input.hooked === true && holdsNoGate(model.agent);
  const needs = hooked ? "harness" : gateNeeds({ ...input, gate: gateOfAutonomy(autonomy) });
  if (needs === "harness")
    return {
      ok: false,
      code: "not_admitted",
      reason: needsFullReason(model.agent, autonomy, hooked),
    };
  if (needs === "home") {
    return {
      ok: false,
      code: "not_admitted",
      reason: `${kindName(model.agent)} cannot prepare Gram's native approval home while this workspace asks (autonomy ${autonomy}). Check codex login and the Gram data directory, or select a prepared gateway home.`,
    };
  }
  if (needs === "mode") {
    return {
      ok: false,
      code: "not_admitted",
      reason: `The charter starts workers in ${input.mode} mode, in which a ${kindName(model.agent)} worker can't ask before a push, and this workspace's autonomy (${autonomy}) says it must. Pick another model, or ask the user to change the charter's worker mode.`,
    };
  }
  return { ok: true };
};

/**
 * The mode to move an orchestrator or worker to after its agent reported a mode change, or
 * `undefined` to leave it alone. A model with no Auto answers an `auto` open by reporting `default`,
 * and a thread nobody watches that stops at every edit is no use, so it goes to
 * `bypassPermissions`; the outward gate still asks there. Any other report is the user's own choice
 * or the charter's stricter mode, and stands.
 */
export const modeAfterDowngrade = (input: {
  readonly openedIn: PermissionMode;
  readonly reported: PermissionMode;
}): PermissionMode | undefined =>
  input.openedIn === "auto" && input.reported === "default" ? "bypassPermissions" : undefined;

export {
  WORKER_STATE_ORDER,
  featureState,
  workerState,
  workerStateBase,
  type WorkerStateInput,
} from "@gram/contracts";

/** Why an orchestration tool refused, as the prefix of its error message. */
export type RefusalCode =
  | "no_authority"
  | "paused"
  | "rate"
  | "not_your_worker"
  | "not_admitted"
  | "outside_workspace"
  | "invalid_feature"
  | "duplicate_repo"
  | "invalid_stage"
  | "invalid_group"
  | "unknown_feature"
  | "not_allowed"
  | "wrong_kind"
  | "unknown_request"
  | "not_joinable"
  | "limit_paused"
  | "limit_unanswered"
  | "unattended"
  | "unattended_cap"
  | "routine_changed"
  | "feature_paused"
  | "unknown_question"
  | "closed"
  | "forwarded"
  | "not_yours"
  | "unknown_machine"
  | "ambiguous_machine"
  | "over_total"
  | "stale_revision"
  | "kept_from_workers"
  | "packing_not_allowed";

/**
 * An `AppToolError` message with its machine-readable prefix, `code: message`, so an agent (and a
 * test) can tell refusals apart without parsing prose.
 */
export const refusal = (code: RefusalCode, message: string): string => `${code}: ${message}`;

/** `USER_HOLD_IDLE_MS` lives in the contracts, so the worker view's hold chip says the same. */
export { USER_HOLD_IDLE_MS };

/**
 * Epoch ms at which the board stops showing the user as talking to a worker, if the worker is idle
 * or cold by then; `undefined` when they aren't. Counted from the user's latest typed input, so
 * writing again restarts it. It is information only: the worker stays its orchestrator's
 * throughout, and nothing it or its orchestrator sends waits for it.
 */
export const userHoldLapsesAt = (memo: {
  readonly userIntervened: boolean;
  readonly userInputAt?: number | undefined;
  readonly lastInputAt: number;
}): number | undefined =>
  memo.userIntervened ? (memo.userInputAt ?? memo.lastInputAt) + USER_HOLD_IDLE_MS : undefined;

/** What `checkWorkerSend` weighs for one `send_message` from an orchestrator to its own worker. */
export interface WorkerSendCheck {
  /** Epoch ms of the orchestrator's earlier sends to this worker. */
  readonly recentSends: ReadonlyArray<number>;
  readonly now: number;
  readonly paused: boolean;
  /** The worker's feature, when the user has paused it (`WorkspaceState.pausedFeatures`). */
  readonly pausedFeature?: string | undefined;
}

export type WorkerSendVerdict =
  | {
      readonly ok: true;
      /** The orchestrator's sends to this worker inside the window, this one included. */
      readonly recentSends: ReadonlyArray<number>;
    }
  | {
      readonly ok: false;
      readonly code: Extract<RefusalCode, "paused" | "feature_paused" | "rate">;
      /** Written for the orchestrator to act on. */
      readonly reason: string;
    };

/**
 * `checkSend` for an orchestrator writing to its own worker. The back-to-back rule is dropped: a
 * worker's first input is the orchestrator's brief, so it would refuse every follow-up until the
 * user typed there. What is left is a pause and the per-minute rate limit every thread has, counted
 * here for each worker on its own (`recentSends` are this pair's). The user writing to the worker
 * neither refuses nor holds the send. It is a
 * loop guard and not a budget: how much an orchestrator says to a worker is otherwise its own
 * business. Hop depth isn't weighed, since these messages always
 * carry depth 1. The refusals no amount of waiting cures come first.
 */
export const checkWorkerSend = (check: WorkerSendCheck): WorkerSendVerdict => {
  if (check.paused) {
    return {
      ok: false,
      code: "paused",
      reason:
        "Orchestration is paused, so messages to workers are refused. Only the user can resume it; end your turn.",
    };
  }
  if (check.pausedFeature !== undefined) {
    return {
      ok: false,
      code: "feature_paused",
      reason: `The user paused feature ${check.pausedFeature}, so its workers get no messages. Only the user can resume it; leave it until a digest says they did.`,
    };
  }
  const recent = check.recentSends.filter((at) => check.now - at < SEND_WINDOW_MS);
  if (recent.length >= SENDS_PER_MINUTE) {
    const oldest = recent[0] ?? check.now;
    const wait = Math.max(1, Math.ceil((SEND_WINDOW_MS - (check.now - oldest)) / 1000));
    return {
      ok: false,
      code: "rate",
      reason: `send_message allows ${SENDS_PER_MINUTE} messages a minute to one worker; try again in ${wait}s, or fold what you have to say into one message.`,
    };
  }
  return { ok: true, recentSends: [...recent, check.now] };
};

export type BudgetVerdict =
  | { readonly ok: true }
  | {
      /** At the concurrency cap: the user may allow this one spawn with a card. */
      readonly ok: false;
      readonly code: "needs_card";
      readonly reason: string;
    };

/**
 * Whether the charter allows another worker now. Workers in parallel is the only thing a charter
 * caps: how long, how much and how often agents work is limited outside the app, by the user's own
 * spending limits, and cost is shown in the ledger without being enforced. At the cap a spawn
 * isn't refused, it asks the user, once.
 */
export const budgetVerdict = (input: {
  readonly charter: Pick<OrchestratorCharter, "maxConcurrentWorkers">;
  readonly liveWorkers: number;
}): BudgetVerdict =>
  input.liveWorkers >= input.charter.maxConcurrentWorkers
    ? {
        ok: false,
        code: "needs_card",
        reason: `${input.liveWorkers} workers are live and the charter allows ${input.charter.maxConcurrentWorkers} at once. The user is asked whether to allow one more.`,
      }
    : { ok: true };

const DEFAULT_OVERLAP_IGNORE_PATHS: ReadonlyArray<string> = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "Cargo.lock",
  "Gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "composer.lock",
  "mix.lock",
  "Package.resolved",
];

/** A live worker's changed files, as paths relative to its repo. */
export interface WorkerFiles {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly files: ReadonlyArray<string>;
  /** What each path holds now (`changedPaths`), where that could be read. */
  readonly signatures?: Readonly<Record<string, string>> | undefined;
}

/**
 * Every pair of workers in the same project whose changed files intersect, keyed by their two ids
 * sorted and joined with a space, with the paths they share, sorted. A path both changed to the
 * same content is no conflict and isn't shared. Per project because separate repos can't conflict.
 */
export const overlapPairs = (
  workers: ReadonlyArray<WorkerFiles>,
  ignorePaths: ReadonlyArray<string> = DEFAULT_OVERLAP_IGNORE_PATHS,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const byFile = new Map<
    string,
    Array<{ readonly threadId: ThreadId; readonly signature: string | undefined }>
  >();
  for (const worker of workers) {
    for (const file of worker.files) {
      if (
        ignorePaths.some((path) =>
          path.includes("/") ? file === path : file.split("/").at(-1) === path,
        )
      )
        continue;
      const key = `${worker.projectId}\0${file}`;
      const touching = byFile.get(key) ?? [];
      touching.push({ threadId: worker.threadId, signature: worker.signatures?.[file] });
      byFile.set(key, touching);
    }
  }
  const pairs = new Map<string, Set<string>>();
  for (const [key, touching] of byFile) {
    const file = key.slice(key.indexOf("\0") + 1);
    for (const a of touching) {
      for (const b of touching) {
        if (a.threadId >= b.threadId) continue;
        if (a.signature !== undefined && a.signature === b.signature) continue;
        const pair = `${a.threadId} ${b.threadId}`;
        pairs.set(pair, (pairs.get(pair) ?? new Set()).add(file));
      }
    }
  }
  return new Map([...pairs].map(([pair, files]) => [pair, [...files].toSorted()]));
};

export const pairThreads = (pair: string): readonly [ThreadId, ThreadId] => {
  const space = pair.indexOf(" ");
  return [ThreadId.make(pair.slice(0, space)), ThreadId.make(pair.slice(space + 1))];
};

/**
 * What a worker is told when another worker's PR merged into its base and changed files it changes
 * too: bring the base in now, even if git merges it cleanly.
 */
export const baseMovedText = (input: {
  readonly pr: string;
  readonly worker: string;
  readonly files: ReadonlyArray<string>;
}): string => {
  const shown = input.files.slice(0, 8).map((file) => `\`${file}\``);
  const more =
    input.files.length > shown.length ? ` and ${input.files.length - shown.length} more` : "";
  return `${input.pr} ("${inlineText(input.worker)}") merged into your base and changed files you change too: ${shown.join(", ")}${more}. Merge or rebase onto the new base now and rerun your checks, even if git reports no conflict, and say in your PR what you kept from each side.`;
};

/**
 * For each worker, the workers in the same project it overlaps (`overlapPairs`); workers that
 * overlap nobody are absent. Ids come out sorted so two builds of the same ledger compare equal.
 */
export const overlaps = (
  workers: ReadonlyArray<WorkerFiles>,
): Readonly<Record<ThreadId, ReadonlyArray<ThreadId>>> => {
  const found = new Map<ThreadId, Set<ThreadId>>();
  for (const pair of overlapPairs(workers).keys()) {
    const [a, b] = pairThreads(pair);
    found.set(a, (found.get(a) ?? new Set()).add(b));
    found.set(b, (found.get(b) ?? new Set()).add(a));
  }
  const out: Record<ThreadId, ReadonlyArray<ThreadId>> = {};
  for (const id of [...found.keys()].toSorted()) out[id] = [...(found.get(id) ?? [])].toSorted();
  return out;
};

const OVERLAP_PATHS_NAMED = 3;

/** The first shared paths and a count of the rest, so a false alarm can be told at a glance. */
export const sharedPathsText = (paths: ReadonlyArray<string>): string =>
  paths.length <= OVERLAP_PATHS_NAMED
    ? paths.join(", ")
    : `${paths.slice(0, OVERLAP_PATHS_NAMED).join(", ")} and ${paths.length - OVERLAP_PATHS_NAMED} more`;

const claimPath = (claim: string): string =>
  claim
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/\*{1,2}$/, "")
    .replace(/\/+$/, "")
    .replace(/^\.$/, "");

const within = (inner: string, outer: string): boolean =>
  // oxlint-disable-next-line gram/no-raw-path -- scope claims are repo-relative strings, not paths
  outer === "" || inner === outer || inner.startsWith(`${outer}/`);

/**
 * Where two advisory `spawn_worker.scope` claims meet: for each pair in which one path contains the
 * other, the narrower of the two. Claims are path prefixes matched on whole segments (`src/api`
 * holds `src/api/x.ts`, not `src/apiary`); a trailing `/`, `/*` or `/**` is ignored, and an empty
 * claim or `.` is the whole repo.
 */
export const scopeOverlap = (
  claimA: ReadonlyArray<string>,
  claimB: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const shared = new Set<string>();
  for (const a of claimA.map(claimPath)) {
    for (const b of claimB.map(claimPath)) {
      if (within(a, b)) shared.add(a);
      else if (within(b, a)) shared.add(b);
    }
  }
  return [...shared].toSorted();
};

interface WorkerSnapshot {
  readonly state: WorkerState;
  readonly feature: string;
  readonly title: string;
  readonly agent?: AgentKind | undefined;
  readonly interface?: string | undefined;
  readonly overlapsWith: ReadonlyArray<string>;
  readonly actionKey?: string | undefined;
  readonly reportKey?: string | undefined;
  readonly turnEnds?: number | undefined;
  readonly quietKey?: string | undefined;
  readonly worktreeMissing?: true | undefined;
  readonly failing?: ReadonlyArray<string> | undefined;
  readonly orphaned?: ReadonlyArray<string> | undefined;
}

const failingPrKeys = (worker: FeatureLedgerEntry["workers"][number]): ReadonlyArray<string> =>
  ledgerPrsOf(worker)
    .filter((pr) => pr.state === "open" && checksOf(pr.checks) === "failing")
    .map(ciFixPrKey)
    .toSorted();

const orphanedChecksNote = (feature: string, pr: string, why: string): string =>
  `Feature ${feature}: ${pr} has failing checks and no live worker owns them (${why}). Follow it up: brief or spawn a worker to fix them, or close the PR; ask the user only if a fix needs them.`;

const reportEvidenceKey = (report: Omit<WorkerReport, "threadId" | "at">): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        report.state,
        report.summary,
        report.interface,
        report.prUrl,
        report.evidence,
        ...(report.learned === undefined ? [] : [report.learned]),
        ...(report.verify === undefined ? [] : [report.verify]),
        ...(report.shared === undefined ? [] : [report.shared]),
      ]),
    )
    .digest("hex");

/** Keep distinct decisions/evidence in order, suppress exact consecutive repeats across digests. */
export const newDigestReports = (
  reports: ReadonlyArray<DigestReport>,
  snapshot: DigestSnapshot,
): ReadonlyArray<DigestReport> => {
  const seen = new Map(Object.entries(snapshot).map(([id, worker]) => [id, worker.reportKey]));
  return reports.filter((report) => {
    const key = reportEvidenceKey(report);
    const repeated = seen.get(report.threadId) === key;
    seen.set(report.threadId, key);
    return !repeated;
  });
};

/** The ledger as of the last acknowledged digest, by thread id; plain JSON, so the outbox stores it as is. */
export type DigestSnapshot = Readonly<Record<string, WorkerSnapshot>>;

export interface DigestDiff {
  /** At most one per worker, in ledger order, workers that have gone last. */
  readonly changes: ReadonlyArray<DigestChange>;
  /** Feature-level transitions, for `OrchestrationDigest.notes`. */
  readonly notes: ReadonlyArray<string>;
  /** Whether this diff alone justifies a turn of the orchestrator now (`Urgency` `now`). */
  readonly worthWaking: boolean;
  /**
   * Nothing in it is `now`, but something is `later`: it rides along on the next digest, or goes on
   * its own after `COALESCE_WINDOW_MS`.
   */
  readonly later: boolean;
  /** What to persist once the digest carrying this diff is acknowledged. */
  readonly nextSnapshot: DigestSnapshot;
}

const QUIET_STATES: ReadonlySet<WorkerState> = new Set<WorkerState>(["briefed", "working"]);

const AT_REST: ReadonlySet<ThreadStatus> = new Set<ThreadStatus>(["idle", "cold"]);

const WENT_QUIET = "ended its turn without reporting; read its last messages with get_thread";

const WORKTREE_GONE =
  "its worktree was deleted outside Gram and its agent stopped, with any uncommitted work lost; restore it with restore_worktree, or archive the worker";

const READY_NEXT = "Merging is the user's: tell them it is ready, and in what order to merge";
const READY_NEXT_FULL =
  "Merge it as your standing decisions and the order of merging allow (`set_auto_merge`, or brief its workers), and tell the user what you merged; ask only what no decision covers";
const DELIVERED_NEXT = "what comes next is yours or the user's to decide";
const MERGED_NEXT =
  "archive its workers with `archive_thread` once nothing waits on them (a stage or monitor of theirs still counts); their worktrees and branches stay";

const featureNote = (
  state: WorkerState,
  workers: ReadonlyArray<WorkerState>,
  autonomy: Autonomy | undefined,
): string | undefined => {
  const readyNext = autonomy === "full" ? READY_NEXT_FULL : READY_NEXT;
  const live = workers.filter((worker) => worker !== "archived");
  const delivered = live.filter((worker) => worker === "delivered").length;
  const beside =
    delivered === 1
      ? "one worker has delivered where no pull request can be opened"
      : `${delivered} workers have delivered where no pull request can be opened`;
  switch (state) {
    case "inReview":
      if (live.length < 2) return undefined;
      return delivered === 0
        ? "every worker now has a pull request in review"
        : `every pull request is now in review, and ${beside}`;
    case "readyToMerge":
      return delivered === 0
        ? `every worker is approved on head with green checks. ${readyNext}`
        : `every pull request is approved on head with green checks, and ${beside}. ${readyNext}; the delivered work is not merged`;
    case "delivered":
      return delivered === live.length
        ? `delivered, with no pull request of its own to merge; act on its report, then archive its ${live.length === 1 ? "worker" : "workers"} with \`archive_thread\` — ${DELIVERED_NEXT}`
        : `every pull request is merged, and ${beside}; that work is not merged — ${DELIVERED_NEXT}`;
    case "merged":
      return `every pull request is merged: ${MERGED_NEXT}`;
    default:
      return undefined;
  }
};

const snapshotStates = (snapshot: DigestSnapshot): ReadonlyMap<string, WorkerState> => {
  const byFeature = new Map<string, Array<WorkerState>>();
  for (const worker of Object.values(snapshot)) {
    byFeature.set(worker.feature, [...(byFeature.get(worker.feature) ?? []), worker.state]);
  }
  return new Map([...byFeature].map(([feature, states]) => [feature, featureState(states)]));
};

/**
 * What a digest says: the ledger now against the snapshot persisted at the last acknowledged
 * digest, so wake reasons decide when a digest goes and never what is in it, and a restart loses
 * nothing. A worker gets one change: a state transition, its arrival or its going (reported as
 * `archived`, with a note, since it is no longer this orchestrator's), a changed `report.interface`
 * (contract skew; a report that leaves the interface out leaves the last one standing), a new
 * overlap, or having stopped without a word. A feature reaching review, readiness, delivery or merge
 * as a whole is a note (`featureNote`).
 *
 * That last one is why a snapshot counts turn ends: a worker that ends a turn without reporting is
 * `working` before and after, and one that did so twice looks the same both times, so a state diff
 * alone would leave the orchestrator waiting on a worker that is waiting on it. `turnEnds` is each
 * worker's count now; one that has grown since the snapshot, on a worker that is at rest and filed
 * no report, is a change. Not when the turn that ended is the one that filed its last report
 * (`turnEndsAtReport`), which the orchestrator has read already, not for a worker the user is
 * talking to, whose turns are the user's to follow, and not while a wrap-up turn sent at that stop
 * (`wrappingUp`) has yet to end: its report says more, and its own silent end is told instead.
 *
 * `worthWaking` is false when nothing changed and no report is unacknowledged, and for noise alone:
 * a worker arriving in, or moving between, `briefed` and `working` is the orchestrator's own spawn
 * or an ordinary turn start. Parking and removing an already parked worker are housekeeping,
 * without change rows; feature notes caused by parking alone ride along on the next digest.
 * Wake reasons the ledger can't show (`wakesWithoutDiff`) are the
 * service's to add. Diffing a ledger against its own `nextSnapshot` yields nothing.
 */
export const digestDiff = (input: {
  readonly snapshot: DigestSnapshot;
  readonly ledger: { readonly features: ReadonlyArray<FeatureLedgerEntry> };
  /** Reports filed since the last acknowledged digest; one without a state counts as a decision. */
  readonly reports: ReadonlyArray<
    Pick<WorkerReport, "threadId"> & { readonly state?: WorkerReport["state"] | undefined }
  >;
  /** What the charter has wake the orchestrator at once beyond what it must act on. */
  readonly wakeAlso?: ReadonlyArray<DigestWakeAlso> | undefined;
  /** Workers removed while parked, including ones archived since the last delivered snapshot. */
  readonly archivedRemovals?: ReadonlyArray<ThreadId> | undefined;
  /** By thread id, how many of each worker's turns have ended with nothing queued behind them. */
  readonly turnEnds?: Readonly<Record<string, number>> | undefined;
  /**
   * By thread id, the interface each worker's reports last stated, for one whose latest report
   * left it out; the snapshot's stands in without it.
   */
  readonly interfaces?: Readonly<Record<string, string>> | undefined;
  /** By thread id, `turnEnds` as of the stop that ended the last turn the worker reported in. */
  readonly turnEndsAtReport?: Readonly<Record<string, number>> | undefined;
  /** Workers sent a wrap-up turn at their last stop, whose report is still to come (`wrapUpDue`). */
  readonly wrappingUp?: ReadonlySet<string> | undefined;
  /** The workspace's level, which decides whose a merge is. */
  readonly autonomy?: Autonomy | undefined;
  /** Epoch ms from the service clock, for quiet ages. */
  readonly now?: number | undefined;
  /**
   * Features the user paused: their workers' changes and reports are still listed, and ride along
   * on the next digest something else sends, but never wake the orchestrator by themselves.
   */
  readonly paused?: ReadonlySet<string> | undefined;
}): DigestDiff => {
  const { snapshot, ledger } = input;
  const reported = new Set<string>(input.reports.map((report) => report.threadId));
  const held = (feature: string) => input.paused?.has(feature) === true;
  const heldThreads = new Set<string>(
    ledger.features.flatMap((feature) =>
      held(feature.feature) ? feature.workers.map((worker) => worker.threadId) : [],
    ),
  );
  const changes: Array<DigestChange> = [];
  const notes: Array<string> = [];
  const next: Record<string, WorkerSnapshot> = {};
  let urgency: Urgency = "none";
  const workers = new Map(
    ledger.features
      .flatMap((feature) => feature.workers)
      .map((worker) => [worker.threadId, worker]),
  );
  const also = new Set(input.wakeAlso ?? []);
  const ownedCi = ciFixOwnedPrs(ledger.features.flatMap((feature) => feature.workers));

  for (const feature of ledger.features) {
    const quietFeature = held(feature.feature);
    const raise = (by: Urgency) => {
      if (!quietFeature) urgency = moreUrgent(urgency, by);
    };
    for (const worker of feature.workers) {
      const before = snapshot[worker.threadId];
      const contract =
        worker.lastReport?.interface ?? input.interfaces?.[worker.threadId] ?? before?.interface;
      const turnEnds = input.turnEnds?.[worker.threadId] ?? 0;
      const quietKey =
        worker.quiet === undefined ? undefined : `${worker.quiet.kind}:${worker.quiet.at}`;
      next[worker.threadId] = {
        state: worker.state,
        feature: worker.feature,
        title: worker.title,
        ...(worker.agent === undefined ? {} : { agent: worker.agent }),
        ...(contract === undefined ? {} : { interface: contract }),
        overlapsWith: [...worker.overlapsWith].toSorted(),
        actionKey: actionEvidenceKey(worker),
        ...(worker.lastReport === undefined
          ? {}
          : { reportKey: reportEvidenceKey(worker.lastReport) }),
        ...(turnEnds === 0 ? {} : { turnEnds }),
        ...(quietKey === undefined ? {} : { quietKey }),
        ...(worker.worktreeMissing === true ? { worktreeMissing: true as const } : {}),
      };
      const failing = failingPrKeys(worker);
      const orphaned = failing.filter((key) => !ownedCi.has(key));
      if (failing.length > 0) next[worker.threadId] = { ...next[worker.threadId]!, failing };
      if (orphaned.length > 0) next[worker.threadId] = { ...next[worker.threadId]!, orphaned };
      for (const key of orphaned) {
        if (before === undefined || before.state === "archived") continue;
        if (before.orphaned?.includes(key) === true) continue;
        notes.push(
          orphanedChecksNote(
            worker.feature,
            key,
            worker.state === "archived"
              ? `its worker ${label(worker.title)} is archived`
              : `the thread of its worker ${label(worker.title)} is closed`,
          ),
        );
        raise("now");
      }
      if (worker.state === "archived") continue;
      const named = { threadId: worker.threadId, feature: worker.feature, title: worker.title };
      const atReport = input.turnEndsAtReport?.[worker.threadId];
      const wentQuiet =
        !worker.userIntervened &&
        !worker.reportStands &&
        input.wrappingUp?.has(worker.threadId) !== true &&
        !(
          AT_REST.has(worker.status) &&
          (worker.waitingOnAutomation === true || (worker.wakes?.length ?? 0) > 0)
        ) &&
        ((worker.quiet !== undefined && quietKey !== before?.quietKey) ||
          (worker.quiet === undefined &&
            turnEnds > (before?.turnEnds ?? 0) &&
            (atReport === undefined || turnEnds > atReport) &&
            AT_REST.has(worker.status) &&
            QUIET_STATES.has(worker.state) &&
            !reported.has(worker.threadId)));
      const quietNote =
        worker.quiet === undefined
          ? WENT_QUIET
          : `went quiet mid-turn: last tool ${workText(worker.quiet.lastTool ?? "none")}, ${Math.max(0, Math.floor(((input.now ?? worker.quiet.at) - worker.quiet.at) / 60_000))} min ago (${worker.quiet.kind === "toolStalled" ? "tool still running with no streamed progress" : "ended its turn without reporting"}); read its last messages with get_thread`;
      const remarks: Array<string> = wentQuiet ? [quietNote] : [];
      const newOverlaps = worker.overlapsWith.filter(
        (id) => before === undefined || !before.overlapsWith.includes(id),
      );
      if (worker.worktreeMissing === true && before?.worktreeMissing !== true)
        remarks.push(WORKTREE_GONE);
      const switched =
        before?.agent !== undefined && worker.agent !== undefined && before.agent !== worker.agent;
      if (switched)
        remarks.push(`continues in ${AGENT_NAMES[worker.agent]} (the user switched it)`);
      if (newOverlaps.length > 0) {
        const files = worker.overlapFiles ?? [];
        remarks.push(
          `advisory overlap, not a verified git conflict: changes the same files as ${newOverlaps.toSorted().join(", ")}${
            files.length === 0 ? "" : ` (${sharedPathsText(files.map(workText))})`
          }`,
        );
      }
      const action =
        before?.actionKey !== undefined && before.actionKey !== actionEvidenceKey(worker)
          ? actionUrgency(worker, also)
          : "none";
      if (action !== "none") remarks.push(actionEvidenceText(worker));
      const alarming = wentQuiet || switched || worker.worktreeMissing === true;
      if (before === undefined) {
        changes.push({
          ...named,
          to: worker.state,
          ...(remarks.length === 0 ? {} : { note: remarks.join("; ") }),
        });
        raise(alarming ? "now" : stateUrgency(undefined, worker.state, also));
        continue;
      }
      if (before.interface !== undefined && contract !== before.interface) {
        remarks.push(
          "its reported interface changed; workers briefed against the old one may be out of date",
        );
      }
      if (before.state === worker.state && remarks.length === 0) continue;
      changes.push({
        ...named,
        from: before.state,
        to: worker.state,
        ...(remarks.length === 0 ? {} : { note: remarks.join("; ") }),
      });
      raise(
        alarming || contract !== before.interface
          ? "now"
          : moreUrgent(action, stateUrgency(before.state, worker.state, also)),
      );
    }
  }

  for (const [threadId, before] of Object.entries(snapshot)) {
    if (next[threadId] !== undefined) continue;
    if (before.state === "archived" || input.archivedRemovals?.includes(ThreadId.make(threadId)))
      continue;
    changes.push({
      threadId: ThreadId.make(threadId),
      feature: before.feature,
      title: before.title,
      from: before.state,
      to: "archived",
      note: "no longer your worker: it was detached or closed",
    });
    if (!held(before.feature)) urgency = "now";
    for (const key of before.failing ?? []) {
      if (ownedCi.has(key) || before.orphaned?.includes(key) === true) continue;
      notes.push(
        orphanedChecksNote(
          before.feature,
          key,
          `its worker ${label(before.title)} was detached or closed`,
        ),
      );
    }
  }

  const previousFeatures = snapshotStates(snapshot);
  for (const feature of ledger.features) {
    const states = feature.workers.map((worker) => worker.state);
    const state = featureState(states);
    const note = featureNote(state, states, input.autonomy);
    if (note !== undefined && previousFeatures.get(feature.feature) !== state) {
      notes.push(`Feature ${feature.feature}: ${note}.`);
    }
  }

  return {
    changes,
    notes,
    ...wakeOf(
      input.reports
        .filter((report) => !heldThreads.has(report.threadId))
        .reduce<Urgency>(
          (most, report) =>
            moreUrgent(
              most,
              report.state === undefined || waitsOnSomeone(workers.get(report.threadId))
                ? "now"
                : reportUrgency(report.state, also),
            ),
          urgency,
        ),
    ),
    nextSnapshot: next,
  };
};

/**
 * The workers a digest's text can leave out (`OrchestrationDigest.quiet`): finished, and with no
 * change, report or flag since the digest the orchestrator last took, so their row would say again
 * what it has already read. Only a `digest` or `away` goes to a session that has read the rows
 * before; a `boot` or `checkpoint` starts one that hasn't, and gets them all.
 */
export const quietWorkers = (input: {
  readonly variant: DigestVariant;
  readonly groups?: ReadonlyArray<FeatureGroupLedgerEntry>;
  readonly features: ReadonlyArray<FeatureLedgerEntry>;
  readonly changes: ReadonlyArray<Pick<DigestChange, "threadId">>;
  readonly reports: ReadonlyArray<Pick<WorkerReport, "threadId">>;
}): ReadonlyArray<ThreadId> => {
  if (input.variant !== "digest" && input.variant !== "away") return [];
  const news = new Set<string>([
    ...input.changes.map((change) => change.threadId),
    ...input.reports.map((report) => report.threadId),
  ]);
  return input.features
    .filter(
      (feature) =>
        !stageHasRemainingSteps(feature.stage) &&
        !(input.groups ?? []).some(
          (group) =>
            group.features.includes(feature.feature) && stageHasRemainingSteps(group.stage),
        ),
    )
    .flatMap((feature) => feature.workers)
    .filter(
      (worker) =>
        FINISHED_STATES.has(worker.state) &&
        !workerHasOngoingWork(worker) &&
        !news.has(worker.threadId) &&
        !worker.userIntervened &&
        worker.pendingRequests.length === 0 &&
        worker.overlapsWith.length === 0 &&
        (worker.wakes ?? []).length === 0,
    )
    .map((worker) => worker.threadId);
};

/**
 * Live workers a digest's text folds into one line (`OrchestrationDigest.unchanged`): no change,
 * report or question about them since the digest the orchestrator last took, so it holds their row
 * already. Like `quietWorkers`, only for a `digest` or `away`; `quiet` ones are left to that.
 */
export const unchangedWorkers = (input: {
  readonly variant: DigestVariant;
  readonly features: ReadonlyArray<FeatureLedgerEntry>;
  readonly changes: ReadonlyArray<Pick<DigestChange, "threadId">>;
  readonly reports: ReadonlyArray<Pick<WorkerReport, "threadId">>;
  /** Threads whose questions the digest carries. */
  readonly asked?: ReadonlyArray<string>;
  readonly quiet: ReadonlyArray<ThreadId>;
}): ReadonlyArray<ThreadId> => {
  if (input.variant !== "digest" && input.variant !== "away") return [];
  const skip = new Set<string>([
    ...input.changes.map((change) => change.threadId),
    ...input.reports.map((report) => report.threadId),
    ...(input.asked ?? []),
    ...input.quiet,
  ]);
  return input.features
    .flatMap((feature) => feature.workers)
    .filter((worker) => worker.state !== "archived" && !skip.has(worker.threadId))
    .map((worker) => worker.threadId);
};

/** What `interfacesRead` keeps of an interface: enough to tell the same one again. */
export const interfaceHash = (contract: string): string =>
  createHash("sha256").update(contract, "utf8").digest("base64url").slice(0, 22);

/**
 * Reports with `interfaceUnchanged` set where the interface is the one this session last read
 * from that worker (`read`, by thread id, of `interfaceHash`es) or an earlier report in the same
 * digest quoted, and what has been read once the digest is taken.
 */
export const markRepeatedInterfaces = (
  reports: ReadonlyArray<DigestReport>,
  read: Readonly<Record<string, string>>,
  maxInterfaceCharacters = Infinity,
): {
  readonly reports: ReadonlyArray<DigestReport>;
  readonly read: Readonly<Record<string, string>>;
} => {
  const next: Record<string, string> = { ...read };
  const marked = reports.map((report) => {
    if (report.interface === undefined) return report;
    const hash = interfaceHash(report.interface);
    const same = next[report.threadId] === hash;
    if (report.interface.length <= maxInterfaceCharacters) next[report.threadId] = hash;
    return same ? { ...report, interfaceUnchanged: true as const } : report;
  });
  return { reports: marked, read: next };
};

/**
 * The groups as a digest carries them: each without the features whose workers are all archived,
 * which the digest's ledger leaves out, so a finished release group doesn't list its whole history
 * on every wake. A feature with no worker yet stays. `known` is every feature, archived ones too.
 */
export const digestGroups = (
  groups: ReadonlyArray<FeatureGroupLedgerEntry>,
  known: ReadonlyArray<FeatureLedgerEntry>,
  visible: ReadonlyArray<FeatureLedgerEntry>,
): ReadonlyArray<FeatureGroupLedgerEntry> => {
  const all = new Set(known.map((feature) => feature.feature));
  const shown = new Set(visible.map((feature) => feature.feature));
  return groups
    .filter((group) => group.state !== "archived")
    .map((group) => ({
      ...group,
      features: group.features.filter((slug) => shown.has(slug) || !all.has(slug)),
    }));
};

/** How long a worker's request waits on the user before its orchestrator hears of it. */
export const REQUEST_PENDING_WAKE_MS = 600_000;
/** How long a worker's question waits before its orchestrator, which may answer it, hears of it. */
export const QUESTION_WAKE_MS = 60_000;

/**
 * How long a request of `kind` waits before it is a wake reason. A question is the orchestrator's
 * to answer (`answer_worker`) at every level of autonomy, so it hears within a minute, which still
 * leaves the user the first go at it; everything else is the user's alone and keeps the ten minutes.
 */
export const requestWakeMs = (kind: string): number =>
  kind === "question" ? QUESTION_WAKE_MS : REQUEST_PENDING_WAKE_MS;

/**
 * The kind a worker's pending request is listed and woken under: an agent's form
 * (`QuestionRequest.personOnly`) as `form`, which only the person answers, so the ledger and its
 * wakes never offer it to `answer_worker` and it waits as long as the user's other requests.
 */
export const pendingKind = (request: PendingRequest): string =>
  request.kind === "question" && request.personOnly === true ? "form" : request.kind;

/** A PR badge reduced to what a wake turns on. */
export interface PrMark {
  /** The PR's number, so a worker moving to another PR reads as that one opening. */
  readonly number?: number | undefined;
  readonly state: "open" | "merged" | "closed";
  readonly checks: ChecksRollup;
  readonly verdictOnHead?: "approved" | "changesRequested" | undefined;
  readonly mergeState?: string | undefined;
}

/** Something the service saw happen to a worker, or to the workspace. `worker` is the thread's title. */
export type WakeEvent =
  | { readonly type: "turnEnded"; readonly worker: string; readonly queueEmpty: boolean }
  | { readonly type: "report"; readonly worker: string; readonly state: WorkerReportState }
  | { readonly type: "completed"; readonly worker: string }
  | {
      readonly type: "workerRemoved";
      readonly worker: string;
      readonly action: "closed" | "detached" | "moved";
      readonly parked: boolean;
    }
  | {
      readonly type: "requestPending";
      readonly worker: string;
      /** `approval`, `question`, `plan` or `form` (`pendingKind`). */
      readonly kind: string;
      readonly pendingMs: number;
    }
  | {
      readonly type: "workerError";
      readonly worker: string;
      /** How it failed (`Thread.lastError`); absent when the thread recorded nothing. */
      readonly error?: WorkerError | undefined;
    }
  | {
      readonly type: "pr";
      readonly worker: string;
      readonly previous: PrMark | undefined;
      readonly current: PrMark | undefined;
    }
  | {
      readonly type: "overlap";
      readonly worker: string;
      readonly other: string;
      /** The paths they share, sorted. */
      readonly files?: ReadonlyArray<string> | undefined;
    }
  | { readonly type: "worktreeMissing"; readonly worker: string }
  | {
      readonly type: "dependencyDrags";
      readonly worker: string;
      /** `owner/repo#N` of the PR the worker's depends on. */
      readonly dependency: string;
      /** What drags, in the ledger's words. */
      readonly why: string;
    }
  | { readonly type: "paused"; readonly reason: PauseReason };

const flatten = (text: string): string =>
  text.replaceAll(/\s+/g, " ").trim().replaceAll("<", "‹").replaceAll(">", "›");

const label = (title: string): string => {
  const flat = flatten(title);
  return `"${flat.length <= 60 ? flat : `${flat.slice(0, 60)}…`}"`;
};

const prReason = (
  previous: PrMark | undefined,
  current: PrMark | undefined,
): string | undefined => {
  if (current === undefined) return undefined;
  const pr = current.number === undefined ? "pull request" : `pull request #${current.number}`;
  const another =
    previous !== undefined && current.number !== undefined && previous.number !== current.number;
  if (previous === undefined || another || current.state !== previous.state) {
    if (current.state === "merged") return `${pr} merged`;
    if (current.state === "closed") return `${pr} closed`;
    return previous === undefined || another ? `${pr} opened` : `${pr} reopened`;
  }
  if (current.state !== "open") return undefined;
  if (current.mergeState === "DIRTY" && previous.mergeState !== "DIRTY")
    return "verified git conflict with base; worker must resolve it";
  if (current.verdictOnHead !== undefined && current.verdictOnHead !== previous.verdictOnHead) {
    return current.verdictOnHead === "approved"
      ? "review approved the head commit"
      : "review requested changes on the head commit";
  }
  if (previous.checks === "pending" && current.checks !== "pending") {
    return current.checks === "failing" ? "checks failed" : "checks passed";
  }
  return undefined;
};

/**
 * The reason an observation wakes the orchestrator, as `OrchestrationDigest.reasons` words it, or
 * `undefined` when it doesn't: a turn ending with input still queued, a request pending
 * no longer than `requestWakeMs`, and a PR badge that moved in no way the orchestrator acts on. Status flips,
 * streaming, queue changes and a worker's review rounds are not events at all.
 */
export const wakeWorthy = (event: WakeEvent): string | undefined => {
  switch (event.type) {
    case "turnEnded":
      return event.queueEmpty ? `${label(event.worker)} finished a turn` : undefined;
    case "report":
      return `${label(event.worker)} reported ${event.state}`;
    case "completed":
      return `${label(event.worker)} was marked completed`;
    case "workerRemoved":
      return event.parked ? undefined : `a worker was ${event.action}`;
    case "requestPending": {
      if (event.pendingMs <= requestWakeMs(event.kind)) return undefined;
      const minutes = Math.floor(event.pendingMs / 60_000);
      return event.kind === "question"
        ? `${label(event.worker)} has had a question open for ${minutes} min; answer_worker can answer it`
        : `${label(event.worker)} has waited ${minutes} min on the user (${event.kind.replaceAll(/[^a-z]/gi, "")})`;
    }
    case "workerError": {
      if (event.error === undefined) return `${label(event.worker)} is in error`;
      if (isSpendCap(event.error))
        return `${label(event.worker)} is paused at its spend cap: "${flatten(event.error.text)}"; only a person raising the cap moves it`;
      if (event.error.refused === true)
        return `${label(event.worker)} was refused by its provider's safety policy: "${flatten(event.error.text)}"; its session still takes messages, but the same request sent again is refused again: give the task to a worker on another agent, or ask the user`;
      const status =
        event.error.httpStatus === undefined ? "" : ` (HTTP ${event.error.httpStatus})`;
      return `${label(event.worker)} is in error, ${event.error.kind}${status}: "${flatten(event.error.text)}"`;
    }
    case "pr": {
      const reason = prReason(event.previous, event.current);
      return reason === undefined ? undefined : `${label(event.worker)}: ${reason}`;
    }
    case "overlap":
      return undefined;
    case "worktreeMissing":
      return `${label(event.worker)} lost its worktree, deleted outside Gram`;
    case "dependencyDrags":
      return `${label(event.worker)}: ${flatten(event.dependency)}, which its PR depends on, drags on (${flatten(event.why)}); stacking on its branch may beat waiting`;
    case "paused":
      return `orchestration paused (${event.reason})`;
  }
};

/** The most of one `Woken by:` entry `serializeDigest` keeps; the rest is clipped. */
export const WAKE_ENTRY_MAX = 200;

/** A wake reason as the service keeps it until a digest carries it. */
export interface PendingReason {
  /** `wakeWorthy`'s words, or the service's own. */
  readonly reason: string;
  /** `WakeEvent.worker`, for a reason about one worker. */
  readonly worker?: string | undefined;
  readonly type?: WakeEvent["type"] | undefined;
}

/**
 * `Woken by:` as the orchestrator reads it: one entry per worker, its reasons after its name in the
 * order they came (`"Mail": reported progress; finished a turn`), and no "was marked completed"
 * beside the "pull request merged" that marked it. A reason about no one stands alone.
 */
export const coalesceReasons = (pending: ReadonlyArray<PendingReason>): ReadonlyArray<string> => {
  const merged = new Set(
    pending
      .filter((each) => each.type === "pr" && /: pull request (#\d+ )?merged$/.test(each.reason))
      .map((each) => each.worker),
  );
  const kept = pending.filter(
    (each) => !(each.type === "completed" && each.worker !== undefined && merged.has(each.worker)),
  );
  const byWorker = new Map<string, Array<string>>();
  const order: Array<{ readonly worker?: string; readonly reason?: string }> = [];
  for (const each of kept) {
    if (each.worker === undefined) {
      order.push({ reason: each.reason });
      continue;
    }
    const said = byWorker.get(each.worker);
    if (said === undefined) {
      byWorker.set(each.worker, [each.reason]);
      order.push({ worker: each.worker });
    } else said.push(each.reason);
  }
  return order.flatMap(({ worker, reason }) => {
    if (worker === undefined) return [reason!];
    const said = byWorker.get(worker)!;
    if (said.length === 1) return said;
    const name = label(worker);
    const rest = said.map((each) =>
      each.startsWith(name) ? each.slice(name.length).replace(/^:? /, "") : each,
    );
    const entries: Array<string> = [];
    let entry = `${name}:`;
    for (const each of rest) {
      const longer = `${entry}${entry.endsWith(":") ? " " : "; "}${each}`;
      if (longer.length > WAKE_ENTRY_MAX && !entry.endsWith(":")) {
        entries.push(entry);
        entry = `${name}: ${each}`;
      } else entry = longer;
    }
    entries.push(entry);
    return entries;
  });
};

/**
 * Wake events whose cause a ledger diff may not show, so the service wakes on them even when
 * `digestDiff` alone says `worthWaking: false`: a request that has merely grown old and a pause
 * change no worker's state. A live worker removed before the snapshot knew it was live still
 * needs attention, even if it was spawned or unparked since that snapshot.
 */
export const wakesWithoutDiff = (event: WakeEvent): boolean =>
  event.type === "requestPending" ||
  event.type === "dependencyDrags" ||
  event.type === "paused" ||
  (event.type === "workerRemoved" && !event.parked);

const TIDY_NAMED = 5;

const named = (labels: ReadonlyArray<string>): string =>
  labels.length <= TIDY_NAMED
    ? labels.join(", ")
    : `${labels.slice(0, TIDY_NAMED).join(", ")} and ${labels.length - TIDY_NAMED} more`;

const stageShort = (stage: FeatureStage | undefined): stage is FeatureStage =>
  stage !== undefined && (stage.plan === undefined || stage.stage !== stage.plan.at(-1));

/**
 * What is left over on the board, as notes for a digest that goes anyway, each said once while
 * it stays true: workers of merged or delivered work that reported done and wait on nothing, a
 * merged feature or group whose stage reads as unfinished, and a group whose every worker is
 * archived. `noted` is the conditions the last acknowledged digest had seen, as keys; one that has
 * stopped holding drops out, so it is said again if it comes back. A note never wakes anyone.
 *
 * A worker of a feature that is becoming `merged` in this very digest is left unnamed, since the
 * feature's own note already says to archive its workers.
 */
export const tidyNotes = (input: {
  readonly snapshot: DigestSnapshot;
  readonly features: ReadonlyArray<FeatureLedgerEntry>;
  readonly groups: ReadonlyArray<FeatureGroupLedgerEntry>;
  readonly noted: ReadonlyArray<string>;
}): { readonly notes: ReadonlyArray<string>; readonly noted: ReadonlyArray<string> } => {
  const before = new Set(input.noted);
  const now: Array<string> = [];
  const fresh = (key: string): boolean => {
    now.push(key);
    return !before.has(key);
  };
  const notes: Array<string> = [];

  const previous = snapshotStates(input.snapshot);
  const idle = input.features.flatMap((feature) =>
    feature.workers.filter(
      (worker) =>
        (worker.state === "merged" || worker.state === "delivered") &&
        worker.lastReport?.state === "done" &&
        AT_REST.has(worker.status) &&
        worker.pendingRequests.length === 0 &&
        !workerHasOngoingWork(worker) &&
        !stageHasRemainingSteps(feature.stage) &&
        !input.groups.some(
          (group) =>
            group.features.includes(feature.feature) && stageHasRemainingSteps(group.stage),
        ),
    ),
  );
  const saidByFeature = new Set(
    input.features
      .filter(
        (feature) =>
          (feature.state === "merged" || feature.state === "delivered") &&
          previous.get(feature.feature) !== feature.state,
      )
      .map((feature) => feature.feature),
  );
  const newIdle = idle.filter(
    (worker) => fresh(`archive:${worker.threadId}`) && !saidByFeature.has(worker.feature),
  );
  if (newIdle.length > 0) {
    const states = new Set(newIdle.map((worker) => worker.state));
    const how = states.size === 2 ? "merged or delivered" : [...states][0]!;
    const older = idle.length - newIdle.length;
    notes.push(
      `Housekeeping: archive ${named(newIdle.map((worker) => label(worker.title)))} with \`archive_thread\`: ${newIdle.length === 1 ? "it is" : "they are"} ${how}, reported done and wait${newIdle.length === 1 ? "s" : ""} on nothing Gram can see. Keep any that still has a next step of its own.${older === 0 ? "" : ` (${older} more noted before.)`}`,
    );
  }

  const behind = [
    ...input.groups.map(({ group, state, stage }) => ({
      key: `stage:group:${group}`,
      what: `group ${group}`,
      state,
      stage,
    })),
    ...input.features.map(({ feature, state, stage }) => ({
      key: `stage:feature:${feature}`,
      what: `feature ${feature}`,
      state,
      stage,
    })),
  ].filter((target) => target.state === "merged" && stageHasRemainingSteps(target.stage));
  const newBehind = behind.filter(({ key }) => fresh(key));
  if (newBehind.length > 0) {
    const at = newBehind.map(({ what, stage }) => `${what} at ${label(stage!.stage)}`);
    notes.push(
      `Merged, but its stage isn't the last: ${at.join(", ")}. A merge doesn't end that process: move the stage when the work does, and leave one the user set to them.`,
    );
  }

  const known = new Set(input.features.map((feature) => feature.feature));
  const empty = input.groups.filter(
    (group) =>
      group.state === "archived" &&
      group.features.some((slug) => known.has(slug)) &&
      (group.stage === undefined || (group.stage.plan !== undefined && stageShort(group.stage))),
  );
  const newEmpty = empty.filter((group) => fresh(`empty:${group.group}`));
  if (newEmpty.length > 0) {
    notes.push(
      `Housekeeping: ${newEmpty.length} archived groups have no live features left and no final stage recorded. Query list_workers({includeArchived: true}) to review their stages, then use set_stage or set_group.`,
    );
  }

  return { notes, noted: now.toSorted() };
};

/** How full an orchestrator's context is, in percent, when its digest says so. */
export const CONTEXT_NOTE_PCT = 90;

/**
 * The digest's context note, once per crossing of `CONTEXT_NOTE_PCT`, and whether it has been
 * given for this crossing. `noted` is what was known before; a reading below the threshold (a
 * compaction, a fresh session) clears it, and no reading leaves it as it was. The agent compacts
 * by itself, so the note asks only that memory be up to date.
 */
export const contextNote = (
  contextPct: number | undefined,
  noted: boolean,
): { readonly note: string | undefined; readonly noted: boolean } => {
  if (contextPct === undefined) return { note: undefined, noted };
  if (contextPct < CONTEXT_NOTE_PCT) return { note: undefined, noted: false };
  if (noted) return { note: undefined, noted };
  return {
    note: `Your context is ${contextPct} % full; write anything unsaved to memory.`,
    noted: true,
  };
};

type BackgroundWork = Pick<BackgroundTask, "kind" | "description" | "command" | "subagentType">;

/** How many pieces of stopped background work a restart names before it counts the rest. */
export const RESTART_WORK_NAMED = 5;

const workLabel = (work: BackgroundWork): string => {
  const shown = workText(work.command ?? work.description);
  switch (work.kind) {
    case "shell":
      return `shell \`${shown}\``;
    case "subagent":
      return `${workText(work.subagentType ?? "")} subagent “${shown}”`.trimStart();
    default:
      return `${work.kind} “${shown}”`;
  }
};

const workList = (lost: ReadonlyArray<BackgroundWork>): string => {
  const shown = lost.slice(0, RESTART_WORK_NAMED).map(workLabel);
  const rest = lost.length - shown.length;
  return `${shown.join("; ")}${rest > 0 ? `; and ${rest} more` : ""}`;
};

/** What the last restart cost one worker, for `restartNote`. */
export interface RestartCost {
  readonly title: string;
  readonly threadId: ThreadId;
  /** Its turn was open when the process died. */
  readonly cutOff: boolean;
  readonly lost: ReadonlyArray<BackgroundWork>;
  /** Gram asked it to continue (`restartContinuation`). */
  readonly continued: boolean;
}

/**
 * The away digest's one note on what the last restart cost the workspace's workers (T3's
 * `RestartBackgroundNote`): every worker cut off mid-turn, which its ledger state still reads as
 * `working` though nothing runs, and the background work that stopped with the process. One note
 * names them all, so no worker drops off the end of the notes. `undefined` when it cost nothing.
 */
export const restartNote = (costs: ReadonlyArray<RestartCost>): string | undefined => {
  const who = (cost: RestartCost) => `“${workText(cost.title)}” [thread ${cost.threadId}]`;
  const cut = costs.filter((cost) => cost.cutOff);
  const stopped = costs.filter((cost) => cost.lost.length > 0);
  if (cut.length === 0 && stopped.length === 0) return undefined;
  const parts: Array<string> = [];
  if (cut.length > 0) {
    const resumed = cut.filter((cost) => cost.continued).map(who);
    const idle = cut.filter((cost) => !cost.continued).map(who);
    parts.push(
      `A restart cut ${cut.length === 1 ? "this worker" : `these ${cut.length} workers`} off mid-turn.${resumed.length === 0 ? "" : ` Gram asked ${resumed.join(", ")} to continue where ${resumed.length === 1 ? "it" : "they"} left off: leave ${resumed.length === 1 ? "it" : "them"}.`}${idle.length === 0 ? "" : ` ${idle.join(", ")} ${idle.length === 1 ? "is" : "are"} idle until messaged, whatever the ledger says: before you set one going again, have it check its worktree, git history and GitHub so no push, pull request or comment goes out twice.`}`,
    );
  }
  if (stopped.length > 0) {
    parts.push(
      `${cut.length > 0 ? "It also stopped" : "A restart stopped"} background work, as the agents described it: ${stopped.map((cost) => `${who(cost)}: ${workList(cost.lost)}`).join("; ")}. Message a worker that was waiting on it.`,
    );
  }
  return parts.join(" ");
};

/**
 * What a worker the restart cut off is sent to pick up again, when the user has that on. `told`
 * says what the cut-off turn did outwardly (`cutOutwardText`); without it, a record that doesn't
 * cover the turn, the worker is asked to check before it repeats anything.
 */
export const restartContinuation = (lost: ReadonlyArray<BackgroundWork>, told?: string): string =>
  `Gram restarted while your turn was running, and that cut it off. ${told === undefined ? "Continue where you left off, after checking your worktree, git history and GitHub: don't repeat a push, a pull request or a comment that already went through." : `${told} Continue where you left off.`} The PR monitors you turned on are still on, and tell you of anything that settled while it was down.${
    lost.length === 0
      ? ""
      : ` The restart also stopped your background work (${workList(lost)}); start again what you still need.`
  }`;

/** What a worker's turn end says about whether it gets a wrap-up turn (`wrapUpDue`). */
export interface WrapUpFacts {
  readonly reason: "completed" | "interrupted" | "error" | "maxTurns";
  /** The host ended the turn itself: a crash, a closed session, the interrupt watchdog. */
  readonly synthesized: boolean;
  /** Nothing was queued behind it. */
  readonly queueEmpty: boolean;
  /** Its orchestrator stopped it with `stop_thread`. */
  readonly stopAsked: boolean;
  /** It called `report` in the turn that ended. */
  readonly reported: boolean;
  /** Gram opened the turn to compact the idle thread. */
  readonly idleCompaction: boolean;
  /** It is waiting out a usage limit, which resumes it on its own. */
  readonly limitWait: boolean;
  /** Archived or marked completed. */
  readonly parked: boolean;
  /** The user paused the workspace or its feature. */
  readonly paused: boolean;
  /** The user typed into it since its last report and still holds it. */
  readonly userIntervened: boolean;
  /**
   * Something it started is still to come back to it, so the stop is a wait, not silence: a
   * scheduled wake, a run or PR monitor, a merge when ready, a PR dependency, a background shell,
   * subagent or workflow, its open `ask_question`, or a request waiting on the user.
   */
  readonly pending: ReadonlyArray<
    "automation" | "dependency" | "background" | "question" | "request"
  >;
  /** The turn that ended was itself a wrap-up, so this stop gets none. */
  readonly afterWrapUp: boolean;
  /** The ledger reads it as having ended its turn without reporting. */
  readonly ledgerQuiet: boolean;
}

/**
 * Whether a worker's stop earns one wrap-up turn, and why: it ended a turn without a `report`
 * (`ended`), or its orchestrator stopped it (`stopped`). Never for a stop that isn't silent: one
 * the user paused, holds or archived, one waiting on a limit or on anything else still to come
 * back to it (`pending`), one that errored or that a restart cut off, or the stop that ends a
 * wrap-up turn itself.
 */
export const wrapUpDue = (facts: WrapUpFacts): "ended" | "stopped" | undefined => {
  if (
    !facts.queueEmpty ||
    facts.reported ||
    facts.idleCompaction ||
    facts.limitWait ||
    facts.parked ||
    facts.paused ||
    facts.userIntervened ||
    facts.pending.length > 0 ||
    facts.afterWrapUp ||
    !facts.ledgerQuiet ||
    facts.reason === "error"
  )
    return undefined;
  if (facts.stopAsked) return "stopped";
  return facts.reason === "interrupted" || facts.synthesized ? undefined : "ended";
};

/** The one turn a worker is sent when it stops without a word (`wrapUpDue`). */
export const wrapUpText = (why: "ended" | "stopped"): string =>
  `${why === "stopped" ? "Your orchestrator stopped you." : "Your turn ended without a `report`."} Don't start new work. Call \`report\` once, saying what is done, what you tried and ruled out, and what remains, then end your turn.`;

const ZONED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * When a `schedule_wake` is due, from exactly one of `at` (an ISO 8601 time with its zone) and
 * `inMinutes`, or why it can't be set: a time that has passed, one more than `WAKE_MAX_MINUTES`
 * ahead, or a string that isn't a time.
 */
export const wakeDueAt = (
  input: { readonly at?: string | undefined; readonly inMinutes?: number | undefined },
  now: number,
): { readonly ok: true; readonly at: number } | { readonly ok: false; readonly reason: string } => {
  if ((input.at === undefined) === (input.inMinutes === undefined)) {
    return { ok: false, reason: "Pass exactly one of `at` and `inMinutes`." };
  }
  const zoned = input.at === undefined || ZONED_TIME.test(input.at.trim());
  const at =
    input.inMinutes !== undefined
      ? now + input.inMinutes * 60_000
      : zoned
        ? Date.parse(input.at ?? "")
        : Number.NaN;
  if (!Number.isFinite(at)) {
    return {
      ok: false,
      reason: `\`at\` must be an ISO 8601 time with its zone, such as 2026-10-01T14:30:00Z; got "${input.at}".`,
    };
  }
  if (at <= now)
    return { ok: false, reason: "That time has passed; a wake must be in the future." };
  if (at - now > WAKE_MAX_MINUTES * 60_000) {
    return {
      ok: false,
      reason: `A wake can be set at most ${WAKE_MAX_MINUTES / 1440} days ahead.`,
    };
  }
  return { ok: true, at };
};

/**
 * `wakeDueAt` for a wake that may wait on a PR or a condition: with either, its time is the
 * fallback, and without one it falls back after the furthest a wake may be set, so none waits
 * forever.
 */
export const prWakeDueAt = (
  input: {
    readonly at?: string | undefined;
    readonly inMinutes?: number | undefined;
    readonly onPr?: PrRef | undefined;
    readonly conditionState?: StoredWakeCondition | undefined;
  },
  now: number,
): ReturnType<typeof wakeDueAt> =>
  (input.onPr !== undefined || input.conditionState !== undefined) &&
  input.at === undefined &&
  input.inMinutes === undefined
    ? { ok: true, at: now + WAKE_MAX_MINUTES * 60_000 }
    : wakeDueAt(input, now);

const factLine = (value: string): string => value.replaceAll(/\s+/g, " ").trim().slice(0, 200);

const factsInline = (facts: Readonly<Record<string, string>>): string =>
  Object.entries(facts)
    .map(([key, value]) => `${key} ${factLine(value)}`)
    .join(", ");

/**
 * What a thread is sent when a wake it set on a condition fires: what it waited for, and the facts
 * of the look that found it met in a fenced block; or, from its time alone, that it didn't happen.
 */
export const conditionWakeText = (wake: {
  readonly note: string;
  readonly setAt: number;
  readonly conditionState: StoredWakeCondition;
}): string => {
  const { spec, fired } = wake.conditionState;
  const set = `The wake you set with schedule_wake at ${minuteOf(wake.setAt)}Z for when ${wakeConditionWhen(spec)}`;
  if (fired === undefined) {
    return `${set} is due: that hadn't happened by then. Your note: ${wake.note}`;
  }
  const block = [
    "```wake-event",
    `condition: ${spec.kind}`,
    ...Object.entries(fired.facts).map(([key, value]) => `${key}: ${factLine(value)}`),
    "```",
  ].join("\n");
  return `${set} fired.\n${block}\nYour note: ${wake.note}`;
};

/** Why an orchestrator's digest is given for a wake on a condition, as `Woken by:` lists it. */
export const conditionWakeReason = (state: StoredWakeCondition): string =>
  state.fired === undefined
    ? `the wake you set for when ${wakeConditionWhen(state.spec)} timed out`
    : `a wake you set fired: ${wakeConditionWhen(state.spec)}`;

/** What a worker is sent when a wake it set falls due. */
export const wakeDueText = (wake: { readonly note: string; readonly setAt: number }): string =>
  `The wake you set with schedule_wake at ${new Date(wake.setAt).toISOString().slice(0, 16)}Z is due. Your note: ${wake.note}`;

/** What an orchestrator's digest notes when a wake it set falls due, or fired on its PR's event. */
export const orchestratorWakeNote = (wake: {
  readonly note: string;
  readonly setAt: number;
  readonly onPr?: PrRef | undefined;
  readonly on?: ReadonlyArray<PrWakeEvent> | undefined;
  readonly fired?: PrWakeFired | undefined;
  readonly conditionState?: StoredWakeCondition | undefined;
}) => {
  const set = `A wake you set with schedule_wake at ${minuteOf(wake.setAt)}Z`;
  const note = `Your note: ${wake.note.replaceAll(/\s+/g, " ").trim()}`;
  const state = wake.conditionState;
  if (state !== undefined) {
    const when = wakeConditionWhen(state.spec);
    return state.fired === undefined
      ? `${set} for when ${when} is due: that hadn't happened by then. ${note}`
      : `${set} fired: ${when} (${factsInline(state.fired.facts)}). ${note}`;
  }
  if (wake.onPr === undefined) return `${set} is due. ${note}`;
  const pr = prRefText(wake.onPr);
  if (wake.fired === undefined) return `${set} on ${pr} is due: ${timedOutWords(wake)}. ${note}`;
  const head = wake.fired.head === undefined ? "" : ` (head ${wake.fired.head})`;
  return `${set} fired: ${pr} ${firedWords(wake.fired)}${head}. ${note}`;
};

const minuteOf = (at: number): string => new Date(at).toISOString().slice(0, 16);

export type { PrWakeFired };

/**
 * What a watch reads of a badge. A badge that didn't read the reviews says nothing of the verdict,
 * so `reviewed` is left off and `verdict` with it.
 */
export const prWatchSeenOf = (badge: PrStatus): PrWatchSeen => {
  const verdict = badge.review?.verdictOnHead;
  return {
    state: badge.state === "MERGED" ? "merged" : badge.state === "CLOSED" ? "closed" : "open",
    ...(badge.headRefOid === undefined ? {} : { head: badge.headRefOid }),
    checks: requiredChecksOf(badge),
    ...(badge.reviewUnread === true
      ? {}
      : { reviewed: true as const, ...(verdict === undefined ? {} : { verdict }) }),
  };
};

/**
 * What a watch keeps once it has seen `badge` after `seen`: the badge's facts. One that didn't read
 * the reviews keeps the verdict `seen` had of the same head; of a head that moved since, it keeps
 * that none had been seen, since any verdict on it is newer than the watch.
 */
export const nextPrWatchSeen = (seen: PrWatchSeen | undefined, badge: PrStatus): PrWatchSeen => {
  const now = prWatchSeenOf(badge);
  if (now.reviewed === true || seen === undefined) return now;
  if (seen.head !== now.head) return { ...now, reviewed: true };
  if (seen.reviewed !== true) return now;
  return {
    ...now,
    reviewed: true,
    ...(seen.verdict === undefined ? {} : { verdict: seen.verdict }),
  };
};

/**
 * The first of `on` (in `PrWakeEvent`'s order) that `badge` shows has happened since `seen`, or
 * `undefined`. Without `seen` the badge is the baseline, except that a PR already merged or closed
 * fires a wake waiting on that at once. A stale badge (carried over failed lookups) says nothing.
 */
export const prWakeEventOf = (
  seen: PrWatchSeen | undefined,
  badge: PrStatus,
  on: ReadonlyArray<PrWakeEvent>,
): PrWakeFired | undefined => {
  if (badge.stale !== undefined) return undefined;
  const now = prWatchSeenOf(badge);
  const fired = (event: PrWakeEvent): PrWakeFired => ({
    event,
    ...(now.head === undefined ? {} : { head: now.head }),
    ...(now.checks === undefined ? {} : { checks: now.checks }),
    ...(now.verdict === undefined ? {} : { verdict: now.verdict }),
  });
  const moved = seen?.head !== undefined && now.head !== undefined && now.head !== seen.head;
  const happened: Record<PrWakeEvent, boolean> = {
    merged: now.state === "merged" && seen?.state !== "merged",
    closed: now.state === "closed" && seen?.state !== "closed",
    headChanged: seen !== undefined && moved,
    checksSettled:
      seen !== undefined &&
      now.state === "open" &&
      (now.checks === "passing" || now.checks === "failing") &&
      (seen.checks === "pending" || moved),
    verdict:
      seen !== undefined &&
      now.reviewed === true &&
      now.verdict !== undefined &&
      (moved || (seen.reviewed === true && now.verdict !== seen.verdict)),
  };
  const event = PrWakeEvents.literals.find((each) => on.includes(each) && happened[each]);
  return event === undefined ? undefined : fired(event);
};

const firedWords = (fired: PrWakeFired): string => {
  switch (fired.event) {
    case "merged":
      return "merged";
    case "closed":
      return "was closed without merging";
    case "headChanged":
      return "got a new push";
    case "checksSettled":
      return `had its checks settle: ${fired.checks ?? "settled"}`;
    case "verdict":
      return fired.verdict === "changesRequested"
        ? "got the review bot's verdict: changes requested"
        : "got the review bot's verdict: approved";
  }
};

const prEventBlock = (pr: PrRef, fired: PrWakeFired): string =>
  [
    "```pr-event",
    `pr: ${prRefText(pr)}`,
    `event: ${fired.event}`,
    ...(fired.head === undefined ? [] : [`head: ${fired.head}`]),
    ...(fired.checks === undefined ? [] : [`checks: ${fired.checks}`]),
    ...(fired.verdict === undefined ? [] : [`verdict: ${fired.verdict}`]),
    "```",
  ].join("\n");

const timedOutWords = (wake: {
  readonly onPr?: PrRef | undefined;
  readonly on?: ReadonlyArray<PrWakeEvent> | undefined;
}): string =>
  wake.onPr === undefined
    ? "due"
    : `nothing it waited for happened by then (${prWakeWhen(wake.onPr, wake.on ?? [])})`;

/**
 * What a thread is sent when a wake it set on another PR fires: the event, with its head in a
 * fenced block, or, from its time alone, that none of its events happened.
 */
export const prWakeText = (
  wake: {
    readonly note: string;
    readonly setAt: number;
    readonly onPr: PrRef;
    readonly on?: ReadonlyArray<PrWakeEvent> | undefined;
  },
  fired: PrWakeFired | undefined,
): string => {
  const set = `The wake you set with schedule_wake at ${minuteOf(wake.setAt)}Z on ${prRefText(wake.onPr)}`;
  if (fired === undefined) {
    return `${set} is due: ${timedOutWords(wake)}. Your note: ${wake.note}`;
  }
  return `${set} fired: it ${firedWords(fired)}.\n${prEventBlock(wake.onPr, fired)}\nYour note: ${wake.note}`;
};

/**
 * Why a dependency drags on, in words, or `undefined` while it doesn't: the dependent PR has
 * conflicted with its base for `DEPENDENCY_DRAG_CONFLICT_MIN` minutes, or the dependency is past
 * `DEPENDENCY_DRAG_ROUNDS` review rounds.
 */
export const dependencyDragWhy = (
  conflictedMin: number | undefined,
  rounds: number | undefined,
): string | undefined => {
  const why = [
    ...(conflictedMin !== undefined && conflictedMin >= DEPENDENCY_DRAG_CONFLICT_MIN
      ? [`conflicted with its base for ${conflictedMin} min`]
      : []),
    ...(rounds !== undefined && rounds > DEPENDENCY_DRAG_ROUNDS
      ? [`the dependency is at review round ${rounds}`]
      : []),
  ];
  return why.length === 0 ? undefined : why.join("; ");
};

/** The events a declared dependency wakes its dependent's thread on. */
export const DEPENDENCY_EVENTS: ReadonlyArray<PrWakeEvent> = ["merged", "closed", "headChanged"];

/** What a thread is sent when a PR its own depends on (`depends_on`) merges, closes or moves. */
export const dependencyWakeText = (
  dependent: PrRef,
  dependency: PrRef,
  fired: PrWakeFired,
): string => {
  const advice =
    fired.event === "merged"
      ? `Bring #${dependent.number} up to date with its base (rebase, or retarget it to the base if it was stacked on #${dependency.number}'s branch) and carry on; merge_when_ready no longer waits for it.`
      : fired.event === "closed"
        ? `It won't merge as it is: decide whether #${dependent.number} still needs it, and drop it with depends_on remove: true if not.`
        : `If #${dependent.number} is stacked on its branch, rebase onto the new head.`;
  return `${prRefText(dependency)}, which your ${prRefText(dependent)} depends on, ${firedWords(fired)}.\n${prEventBlock(dependency, fired)}\n${advice}`;
};

const FEATURE_SLUG_MAX = 48;

/**
 * `spawn_worker`'s `feature` argument as a slug of `[a-z0-9-]`, 1 to 48 characters, or `undefined`
 * when nothing usable is left or it is too long. Lower-cased, every other run of characters becomes
 * one `-`, and a leading `feat/` is dropped, since agents often pass the branch they have in mind.
 */
export const featureSlug = (raw: string): string | undefined => {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/^feat\//, "")
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  return slug === "" || slug.length > FEATURE_SLUG_MAX ? undefined : slug;
};

const TASK_FEATURE_WORDS = 5;

/**
 * The feature a worker the user started from their own words (New task, straight to a worker)
 * joins: the first line's first few words as a slug, cut at a word to leave room for a number, and
 * numbered past the features `taken` already, so it is a feature of its own on a branch of its own.
 * `task` when the words make no slug.
 */
export const taskFeature = (text: string, taken: ReadonlySet<string>): string => {
  const line = text.split("\n").find((each) => each.trim() !== "") ?? "";
  const words = line
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
  let base = "";
  for (const word of words.slice(0, TASK_FEATURE_WORDS)) {
    const next = base === "" ? word : `${base}-${word}`;
    if (next.length > FEATURE_SLUG_MAX - 3) break;
    base = next;
  }
  if (base === "") base = words[0]?.slice(0, FEATURE_SLUG_MAX - 3) || "task";
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
};

/**
 * A feature's branch, the same name in every repo it touches: `feat/<slug>`, or
 * `undefined` for a feature `featureSlug` refuses. A slug is within what `@gram/git`'s
 * `isValidGitRefCharset` lets into git argv (ASCII alphanumerics and `-`, no leading `-`), so that
 * package isn't imported here for a check that can't fail.
 */
export const featureBranch = (feature: string): string | undefined => {
  const slug = featureSlug(feature);
  return slug === undefined ? undefined : `feat/${slug}`;
};

/** What `joinRefusal` reads of the thread that would join. */
export interface JoiningThread {
  readonly id: ThreadId;
  readonly role?: ThreadRole | undefined;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly spawnedBy?: SpawnedBy | undefined;
  readonly model: Pick<ModelRef, "agent">;
  readonly checkout: { readonly kind: "main" | "worktree" };
}

/**
 * Why `thread` can't become a worker of `holder`, the orchestrator holding `workspaceId`'s slot,
 * or `undefined` when it can. An orchestrator or a dream never joins, a worker already its
 * own needn't, an agent kind not admitted as a worker can't, and a thread outside any repo, or in a
 * repo's main checkout, has no worktree of its own to be a worker in: the main checkout is where the
 * orchestrator's own edits are measured. `relocating` names the worktree it moves into.
 */
export const joinRefusal = (input: {
  readonly thread: JoiningThread;
  readonly holder: ThreadId;
  readonly workspaceId: WorkspaceId;
  readonly inRepo: boolean;
  readonly relocating: boolean;
}): string | undefined => {
  const { thread } = input;
  if (thread.role === "orchestrator" || thread.id === input.holder) {
    return "An orchestrator can't be added to a workspace or moved between them: it is its workspace's for as long as it lives. Close it and open one where it's wanted.";
  }
  if (thread.role === "dream")
    return "A memory update belongs to its workspace and can't join another.";
  if (thread.spawnedBy?.threadId === input.holder && thread.workspaceId === input.workspaceId) {
    return "It is already a worker of this workspace.";
  }
  if (!admittedForRole(thread.model.agent, "worker")) {
    return `It runs on ${thread.model.agent}, which isn't admitted as a worker.`;
  }
  if (input.relocating) return undefined;
  if (!input.inRepo) return "It isn't in a git repository, so it can't be a worker.";
  if (thread.checkout.kind !== "worktree") {
    return "It works in the repo's main checkout. A worker works in a worktree of its own: move it into one first (move_to_worktree), or name the worktree it works in.";
  }
  return undefined;
};

const BASE_BRANCHES = new Set(["main", "master", "trunk", "develop"]);

/**
 * The feature a thread joining a workspace goes under: the one asked for, as a slug; else the
 * feature of a worker already on its branch, so a sibling's change stays one feature; else its
 * branch without the conventional prefix (`fix/reopen-tabs` → `reopen-tabs`), numbered past a
 * feature of that name on another branch; else, on a base branch or none, its title as a new task's
 * feature is named. `undefined` only for an asked-for name `featureSlug` refuses.
 */
export const joinedFeature = (input: {
  readonly requested?: string | undefined;
  readonly branch?: string | undefined;
  readonly title: string;
  /** The workspace's workers now, each by feature and branch. */
  readonly workers: ReadonlyArray<{
    readonly feature: string;
    readonly branch?: string | undefined;
  }>;
}): string | undefined => {
  if (input.requested !== undefined) return featureSlug(input.requested);
  const taken = new Set(input.workers.map((worker) => worker.feature));
  const branch = input.branch?.trim();
  if (branch !== undefined && branch !== "" && !BASE_BRANCHES.has(branch)) {
    const sibling = input.workers.find((worker) => worker.branch === branch);
    if (sibling !== undefined) return sibling.feature;
    const base = featureSlug(branch.replace(/^[a-z]+\//i, "").slice(0, FEATURE_SLUG_MAX - 3));
    if (base !== undefined) {
      let slug = base;
      for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
      return slug;
    }
  }
  return taskFeature(input.title, taken);
};

export type StageVerdict =
  | { readonly ok: true; readonly stage: FeatureStage }
  | { readonly ok: false; readonly code: "invalid_stage"; readonly reason: string };

const stageRefused = (reason: string): StageVerdict => ({
  ok: false,
  code: "invalid_stage",
  reason,
});

/**
 * The stage to store for a `set_stage` call or the user's click, or why not. Names are trimmed,
 * 1 to `FEATURE_STAGE_MAX` characters; a plan is de-duplicated and holds at most
 * `FEATURE_PLAN_MAX_STAGES` of them, and `stage` must be one of it. Without a `plan` the target
 * keeps the plan it has and `stage` must be one of that, so advancing is a one-field call; an empty
 * `plan` drops the plan and leaves a free label. A note longer than `FEATURE_STAGE_NOTE_MAX` is
 * refused rather than cut, so what is stored is what was said.
 */
export const stageUpdate = (input: {
  readonly current: FeatureStage | undefined;
  readonly stage: string;
  readonly plan?: ReadonlyArray<string> | undefined;
  readonly note?: string | undefined;
  readonly setBy: FeatureStage["setBy"];
  readonly now: number;
}): StageVerdict => {
  const stage = input.stage.trim();
  const given =
    input.plan === undefined ? undefined : [...new Set(input.plan.map((s) => s.trim()))];
  const names = [stage, ...(given ?? [])];
  if (names.some((name) => name === "")) return stageRefused("A stage needs a name.");
  const long = names.find((name) => name.length > FEATURE_STAGE_MAX);
  if (long !== undefined) {
    return stageRefused(
      `"${long.slice(0, FEATURE_STAGE_MAX)}…" is too long; a stage's name is at most ${FEATURE_STAGE_MAX} characters.`,
    );
  }
  if (given !== undefined && given.length > FEATURE_PLAN_MAX_STAGES) {
    return stageRefused(
      `A plan has at most ${FEATURE_PLAN_MAX_STAGES} stages; this one has ${given.length}. Keep it to the steps worth showing.`,
    );
  }
  const plan = given === undefined ? input.current?.plan : given.length === 0 ? undefined : given;
  if (plan !== undefined && !plan.includes(stage)) {
    return stageRefused(
      given === undefined
        ? `"${stage}" isn't in this plan (${plan.join(" → ")}). Name one of those, or pass a new plan.`
        : `"${stage}" isn't one of the plan you passed (${plan.join(" → ")}).`,
    );
  }
  const note = input.note?.trim();
  if (note !== undefined && note.length > FEATURE_STAGE_NOTE_MAX) {
    return stageRefused(
      `A stage's note is at most ${FEATURE_STAGE_NOTE_MAX} characters; this one has ${note.length}. Shorten it, or put the detail in memory.`,
    );
  }
  return {
    ok: true,
    stage: {
      ...(plan === undefined ? {} : { plan }),
      stage,
      ...(note === undefined || note === "" ? {} : { note }),
      setBy: input.setBy,
      setAt: input.now,
    },
  };
};

/**
 * The workspace's groups with `feature` in `group`, or in none when `group` is `undefined`. A
 * feature is in one group at most, so it leaves the one it was in; a group left with no features
 * and no stage is dropped, and one that keeps a stage stays, since somebody's word is on it.
 * Returns the record it was given when nothing moves.
 */
export const regroup = (
  groups: Readonly<Record<string, FeatureGroup>>,
  feature: string,
  group: string | undefined,
): Readonly<Record<string, FeatureGroup>> => {
  if (
    Object.entries(groups).every(
      ([name, each]) => each.features.includes(feature) === (name === group),
    ) &&
    (group === undefined || groups[group] !== undefined)
  ) {
    return groups;
  }
  const next: Record<string, FeatureGroup> = {};
  for (const [name, each] of Object.entries(groups)) {
    const features = each.features.filter((slug) => slug !== feature);
    if (name === group) next[name] = { ...each, features: [...features, feature] };
    else if (features.length > 0 || each.stage !== undefined) next[name] = { ...each, features };
  }
  if (group !== undefined && next[group] === undefined) next[group] = { features: [feature] };
  return next;
};

/** The slug of the group a feature is in, if any. */
export const groupOf = (
  groups: Readonly<Record<string, FeatureGroup>> | undefined,
  feature: string,
): string | undefined =>
  Object.entries(groups ?? {}).find(([, each]) => each.features.includes(feature))?.[0];

/**
 * Whether the user was already away when the orchestrator took its last digest, which told it how
 * to write for their return (`OrchestrationDigest.userStillAway`). A `boot` starts a session that
 * hasn't read it, so it never is.
 */
export const userStillAway = (
  awayMinutes: number | undefined,
  lastDigestAt: number | undefined,
  now: number,
  variant: DigestVariant,
): boolean =>
  variant !== "boot" &&
  awayMinutes !== undefined &&
  lastDigestAt !== undefined &&
  lastDigestAt - (now - awayMinutes * 60_000) >= USER_AWAY_AFTER_MINUTES * 60_000;

/**
 * Whole minutes the user has been away from Gram at `now`, for a digest to say, given when the app
 * last stopped being in use; `undefined` while they are at it or away less than
 * `USER_AWAY_AFTER_MINUTES`.
 */
export const userAwayMinutes = (
  inactiveSince: number | undefined,
  now: number,
): number | undefined => {
  if (inactiveSince === undefined) return undefined;
  const minutes = Math.floor((now - inactiveSince) / 60_000);
  return minutes >= USER_AWAY_AFTER_MINUTES ? minutes : undefined;
};

/**
 * Whole minutes since the user last wrote in the orchestrator's conversation, for a digest to say
 * they may still be in it; `undefined` when they never wrote, wrote
 * `USER_IN_CONVERSATION_MINUTES` or more ago, or are away from the app, which the digest says
 * instead.
 */
export const userWroteMinutesAgo = (
  lastWroteAt: number | undefined,
  now: number,
  awayMinutes: number | undefined,
): number | undefined => {
  if (lastWroteAt === undefined || awayMinutes !== undefined || lastWroteAt > now) return undefined;
  const minutes = Math.floor((now - lastWroteAt) / 60_000);
  return minutes < USER_IN_CONVERSATION_MINUTES ? minutes : undefined;
};

/**
 * Whether a session of `thread` drives the user's browser. Each scope has its own consent, and
 * its agent's consent (`browserUseAllowed`, one per agent) has to allow it as well: an
 * orchestrator by `workspaces.orchestratorBrowser`, a worker given it at spawn or by the user
 * while `workspaces.workerBrowser` stays on, a plain thread the user gave it. A dream never.
 * Read again at every open, so turning a consent off takes it away from the next session.
 */
export const browserFor = (
  thread: Pick<Thread, "role" | "spawnedBy" | "browser" | "model">,
  audience: ToolAudience,
  settings: Settings,
): boolean => {
  if (thread.role === "dream" || !browserUseAllowed(settings, thread.model.agent)) return false;
  if (audience === "orchestrator") return orchestratorBrowserOn(settings);
  if (thread.browser !== true) return false;
  return thread.spawnedBy === undefined || workerBrowserOn(settings);
};

/**
 * `browserFor` as the session policy's fields: `browser`, the sites and apps it is limited to
 * (`browserScope`: its workspace's lists in `charter`, otherwise the user-wide ones), and for a Codex thread the surfaces of computer use the user kept
 * (`codexSurfaces`), left out while they are all kept.
 */
export const browserGrant = (
  thread: Pick<Thread, "role" | "spawnedBy" | "browser" | "model">,
  audience: ToolAudience,
  settings: Settings,
  charter?: Pick<OrchestratorCharter, "browserSites" | "browserApps">,
): {
  readonly browser?: true;
  readonly browserSurfaces?: CodexSurfaces;
  readonly browserScope?: BrowserScope;
  readonly browserAsk?: true;
} => {
  if (!browserFor(thread, audience, settings)) return {};
  const scope = browserScope(settings, charter);
  const limited = {
    ...(scope === undefined ? {} : { browserScope: scope }),
    ...(settings.agents.browserAskEachAction === true ? { browserAsk: true as const } : {}),
  };
  if (thread.model.agent !== "codex") return { browser: true, ...limited };
  const surfaces = codexSurfaces(settings);
  return surfaces.chrome && surfaces.inApp && surfaces.apps
    ? { browser: true, ...limited }
    : { browser: true, browserSurfaces: surfaces, ...limited };
};
