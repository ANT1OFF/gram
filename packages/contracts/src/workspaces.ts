import * as Schema from "effect/Schema";
import { DraftId } from "./attachments.ts";
import { type AgentKind, ModelRef, PermissionMode, UserInput } from "./domain.ts";
import { SupportedTaskModelSelection } from "./task-preflight.ts";
import { ProjectId, ThreadId, WorkspaceId } from "./ids.ts";
import { currentAntigravityModel } from "./models.ts";
import { MergeReviewPolicy, RepoMergeReviewPolicies } from "./merge-policy.ts";
import {
  type AvailableModels,
  ModelSlot,
  RECOMMENDED,
  type RecommendationTable,
  resolveTier,
  setupOf,
  type Tier,
  tierAgents,
  tierEffort,
  TierRef,
  UnknownTierRef,
  firstChoiceOf,
  isTierRef,
  tierMissingWhy,
  unknownTierWhy,
} from "./recommended.ts";
import { FeatureStage, OrchestrationPause } from "./orchestration.ts";
import { sharingAllowed, type WorkerPackingAllowance } from "./worker-packing-allowance.ts";
import { WORKERS_PER_MACHINE_DEFAULT, WORKERS_PER_MACHINE_MAX } from "./worker-packing.ts";
import { ResourceName } from "./wake-conditions.ts";
import { WorkspaceRoutines } from "./routines.ts";

/** An embedding app's id for an environment: short, printable, no spaces. */
export const WorkspaceEnvironment = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
);

/** A named set of projects one orchestrator works across. */
export const Workspace = Schema.Struct({
  id: WorkspaceId,
  name: Schema.String,
  projectIds: Schema.NonEmptyArray(ProjectId),
  /** The project the orchestrator's own session runs in; one of `projectIds`. */
  homeProjectId: ProjectId,
  /** The slot: the one thread allowed to orchestrate here. Absent while nobody holds it. */
  orchestratorThreadId: Schema.optionalKey(ThreadId),
  /** Epoch ms. */
  createdAt: Schema.Number,
  /**
   * Made for an orchestrator started from a thread profile (`ThreadProfile.role`). Its home
   * project is a folder of no repository, and a worker spawned there gets a new folder of its own,
   * laid with the profile's files and skills and held to its MCP server and level, on its
   * orchestrator's machine. A worker spawned in a repository the workspace takes in works in a
   * worktree, as anywhere else.
   */
  fromProfile: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The environment its machine starts in, by the embedding app's id for one (the embed's
   * `environments`). Absent: the app's default. Gram keeps it and hands it on; the app decides
   * what it is and whether it may be used.
   */
  environment: Schema.optionalKey(WorkspaceEnvironment),
});
export type Workspace = typeof Workspace.Type;

/** `workspace` with its environment as a save says: a new one, the default again (null), or kept. */
export const withWorkspaceEnvironment = (
  workspace: Workspace,
  environment: string | null | undefined,
): Workspace => {
  if (environment === undefined) return workspace;
  const { environment: _was, ...rest } = workspace;
  return environment === null ? rest : { ...rest, environment };
};

/** A project-derived name, with a numbered suffix when another workspace already uses it. */
export const availableWorkspaceName = (projectName: string, names: readonly string[]): string => {
  const base = projectName.trim() || "Workspace";
  const taken = new Set(names.map((name) => name.trim().toLowerCase()));
  let name = base;
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix++) name = `${base} (${suffix})`;
  return name;
};

const AtLeastOne = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** The longest `useFor` note a worker model may carry; it goes into the orchestrator's context. */
export const WORKER_MODEL_NOTE_MAX = 300;

const WorkerModelNotes = {
  useFor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(WORKER_MODEL_NOTE_MAX))),
  default: Schema.optionalKey(Schema.Boolean),
};

/**
 * A model a worker may be spawned on, with what the user wants it used for. A bare `ModelRef` is
 * one too, allowed with no note. An entry that follows a tier is resolved on the machine the
 * worker runs on; with no note of its own it carries the tier's.
 */
export const PinnedWorkerModel = Schema.Struct({ ...ModelRef.fields, ...WorkerModelNotes });
export type PinnedWorkerModel = typeof PinnedWorkerModel.Type;
export const WorkerModel = Schema.Union([
  PinnedWorkerModel,
  Schema.Struct({ ...TierRef.fields, ...WorkerModelNotes }),
  Schema.Struct({ ...UnknownTierRef.fields, ...WorkerModelNotes }),
]);
export type WorkerModel = typeof WorkerModel.Type;

/** The slot a worker model is, without the user's note about it. */
export const modelSlotOf = ({
  useFor: _useFor,
  default: _default,
  ...slot
}: WorkerModel): ModelSlot => slot;

/**
 * A roster entry as it runs on one machine: concrete, with the tier it follows, if it does, and
 * the harness it keeps to (`tierAgent`) when its slot names one.
 */
export type RosterModel = PinnedWorkerModel & {
  readonly tier?: Tier;
  readonly tierAgent?: AgentKind;
  /** The tier it follows when only a newer Gram knows it: never run, so the default stands in. */
  readonly unknownTier?: string;
};

/** The model a roster entry runs on, without the user's note about it or its tier. */
export const modelRefOf = ({
  useFor: _useFor,
  default: _default,
  tier: _tier,
  tierAgent: _tierAgent,
  unknownTier: _unknownTier,
  ...model
}: RosterModel): ModelRef => model;

/**
 * How the orchestrator names a roster entry: `agent:model` for a pinned one, and `tier:<tier>`
 * (`tier:<tier>:<agent>` when it keeps to one harness) for one that follows a tier, since two
 * tiers can resolve to the same model at different efforts.
 */
export const rosterName = (entry: RosterModel): string => {
  const tier = entry.tier ?? entry.unknownTier;
  return tier === undefined
    ? `${entry.agent}:${entry.model}`
    : `tier:${tier}${entry.tierAgent === undefined ? "" : `:${entry.tierAgent}`}`;
};

/**
 * A roster entry as it runs on a machine that lists `available`. A pinned one is as stored; one
 * that follows a tier is resolved now and, with no note of its own, carries the tier's. A tier
 * nothing here fills comes back as its first choice, with `missing` saying why it can't run.
 */
export const rosterModelHere = (
  entry: WorkerModel,
  available: AvailableModels,
  table: RecommendationTable = RECOMMENDED,
): { readonly entry: RosterModel; readonly missing?: string } => {
  if (!("tier" in entry)) return { entry: currentAntigravityModel(entry) };
  if (!isTierRef(entry)) {
    const stand = firstChoiceOf({ tier: "lead" }, table);
    const kept = entry.agent === "claude" || entry.agent === "codex" ? entry.agent : undefined;
    return {
      entry: {
        ...stand,
        ...(entry.useFor === undefined ? {} : { useFor: entry.useFor }),
        ...(entry.default === undefined ? {} : { default: entry.default }),
        unknownTier: entry.tier,
        ...(kept === undefined ? {} : { tierAgent: kept }),
      },
      missing: unknownTierWhy(entry.tier),
    };
  }
  const { tier, agent: own, variant, useFor, default: isDefault } = entry;
  const notes = {
    useFor: useFor ?? table.tiers[tier].note,
    ...(isDefault === undefined ? {} : { default: isDefault }),
    tier,
    ...(own === undefined ? {} : { tierAgent: own }),
  };
  const resolved = resolveTier(
    table,
    {
      tier,
      ...(own === undefined ? {} : { agent: own }),
      ...(variant === undefined ? {} : { variant }),
    },
    available,
  );
  if (resolved !== undefined) return { entry: { ...resolved.ref, ...notes } };
  const agent = own ?? tierAgents(table, tier, setupOf(available))[0] ?? table.both[tier];
  return {
    entry: {
      agent,
      model: table.tiers[tier][agent].models[0],
      variant: variant ?? tierEffort(table, tier, agent),
      ...notes,
    },
    missing: tierMissingWhy(
      table,
      { tier, ...(own === undefined ? {} : { agent: own }) },
      available,
    ),
  };
};

/**
 * How far an orchestrator and its workers go without asking. `supervised` asks before anything
 * leaves the machine: a push, a PR, a merge. `publish` lets them push branches and open PRs, and
 * asks before what can't be taken back: merging or closing a PR, a release, a workflow run.
 * `full` asks about nothing, and lets the orchestrator merge. The level decides only what leaves
 * the machine: answering workers' questions, their messages and restarts are the same at each.
 */
export const Autonomy = Schema.Literals(["supervised", "publish", "full"]);
export type Autonomy = typeof Autonomy.Type;

/**
 * The level a charter without one works at: a workspace made before new ones started at `full`
 * (`DEFAULT_CHARTER`) never wrote its level down, and keeps the one it had.
 */
export const DEFAULT_AUTONOMY: Autonomy = "publish";

/**
 * Why a connector entry can't be kept, or `undefined`: an entry is an MCP server's name, or a URL
 * pattern (an entry with `://`, where `*` matches anything), which is how a claude.ai connector is
 * matched. Settings and charters reach sync and the diagnostics report, so a URL may name a
 * server's address and nothing more: userinfo, a query or a fragment could carry a credential, and
 * none is needed to match a connector.
 */
export const connectorEntryProblem = (entry: string): string | undefined => {
  const trimmed = entry.trim();
  if (trimmed === "") return "Name a connector.";
  if (trimmed.length > 300) return "That is too long for a connector's name or address.";
  if (!trimmed.includes("://")) return undefined;
  return /^[a-z][a-z0-9+.-]*:\/\/[^\s/@?#]+(?:\/[^\s?#]*)?$/i.test(trimmed)
    ? undefined
    : "Give the connector's address alone, without a user name, query or fragment: nothing there is needed to match it, and settings aren't a place for credentials.";
};

/**
 * The connectors and MCP servers a workspace's threads get beside Gram's own: only those
 * matching `allow`, or all but those matching `deny`, each entry as `connectorEntryProblem` takes
 * it. Stored as plain strings so a charter with an entry today's rules refuse still loads; read it
 * through `connectorSetOf`, which drops those.
 */
export const ConnectorSet = Schema.Union([
  Schema.Struct({ allow: Schema.Array(Schema.String) }),
  Schema.Struct({ deny: Schema.Array(Schema.String) }),
]);
export type ConnectorSet = typeof ConnectorSet.Type;

const keptEntries = (entries: ReadonlyArray<string>): Array<string> => [
  ...new Set(
    entries
      .map((entry) => entry.trim())
      .filter((entry) => connectorEntryProblem(entry) === undefined),
  ),
];

/** A charter's connector set, trimmed and without entries that can't be kept; absent gives all. */
export const connectorSetOf = (
  charter: Pick<OrchestratorCharter, "connectors">,
): ConnectorSet | undefined => {
  const set = charter.connectors;
  if (set === undefined) return undefined;
  return "allow" in set ? { allow: keptEntries(set.allow) } : { deny: keptEntries(set.deny) };
};

const urlPattern = (entry: string): RegExp =>
  new RegExp(
    `^${entry
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  );

/** An MCP server as a connector entry matches it: by its name, or by the URL it is reached at. */
export interface ConnectorIdentity {
  readonly name: string;
  readonly url?: string | undefined;
}

/**
 * Whether one of `entries` names `server`, as Claude Code matches `allowedMcpServers`: an entry
 * with `://` by the server's URL, any other by its name.
 */
export const connectorListed = (
  entries: ReadonlyArray<string>,
  server: ConnectorIdentity,
): boolean =>
  entries.some((entry) =>
    entry.includes("://")
      ? server.url !== undefined && urlPattern(entry).test(server.url)
      : entry === server.name,
  );

/** Whether `set` leaves `server` out of a session; nothing is left out without a set. */
export const leftOutBy = (set: ConnectorSet | undefined, server: ConnectorIdentity): boolean =>
  set === undefined
    ? false
    : "allow" in set
      ? !connectorListed(set.allow, server)
      : connectorListed(set.deny, server);

/** Whether `list` lets `entry` through: the same entry, or a pattern matching a plain address. */
export const coveredBy = (list: ReadonlyArray<string>, entry: string): boolean =>
  list.includes(entry) ||
  (entry.includes("://") &&
    !entry.includes("*") &&
    connectorListed(list, { name: "", url: entry }));

/**
 * The entries of two allowlists that each lets through, for a session held to both: an entry of
 * one is kept when the other names it, by the same name, or by a URL pattern that matches it. An
 * entry only a pattern of both would let through is dropped, so the result never lets in what
 * either list keeps out.
 */
export const narrowAllowlist = (
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  ...new Set([...a.filter((entry) => coveredBy(b, entry)), ...b.filter((e) => coveredBy(a, e))]),
];

/** How many new items (see `memoryUpdateRuleOf`) an automatic memory update waits for. */
export const AutomaticDreamThreshold = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 1000 }),
);

/**
 * How a workspace's memory updates land: `review` drafts each one for the user to adopt or
 * discard; `auto` applies each valid one at once as a new memory version, which History keeps
 * and Revert undoes.
 */
export const MemoryUpdateMode = Schema.Literals(["review", "auto"]);
export type MemoryUpdateMode = typeof MemoryUpdateMode.Type;

/** How often a scheduled memory update may run, in hours. */
export const MemoryUpdateEveryHours = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 168 }),
);

/** Hours between automatic memory updates when a charter sets only the item minimum. */
export const DEFAULT_MEMORY_UPDATE_EVERY_HOURS = 24;

/** New items an automatic memory update waits for when a charter sets only the hours. */
export const DEFAULT_MEMORY_UPDATE_MIN_ITEMS = 50;

/** When automatic memory updates run: both conditions must hold. */
export interface MemoryUpdateRule {
  /** At least this many hours since the last memory update began. */
  readonly everyHours: number;
  /**
   * At least this many new items since the last update's cursor: worker reports that say what they
   * learned, merges, answered questions and finished threads.
   */
  readonly minItems: number;
}

/**
 * A charter's automatic memory update rule, or undefined when updates run only when asked. Either
 * field turns them on and the other takes its default, so a charter saved with only the old
 * completed-thread threshold or only the old schedule still runs updates, now behind both.
 */
export const memoryUpdateRuleOf = (charter: {
  readonly memoryUpdateEveryHours?: number | undefined;
  readonly automaticDreamThreshold?: number | undefined;
}): MemoryUpdateRule | undefined =>
  charter.memoryUpdateEveryHours === undefined && charter.automaticDreamThreshold === undefined
    ? undefined
    : {
        everyHours: charter.memoryUpdateEveryHours ?? DEFAULT_MEMORY_UPDATE_EVERY_HOURS,
        minItems: charter.automaticDreamThreshold ?? DEFAULT_MEMORY_UPDATE_MIN_ITEMS,
      };

/**
 * A charter's memory update mode. Absent is review, for a workspace made before new ones started
 * in Auto (`NEW_WORKSPACE_CHOICES`): Review was what it showed, and picking it there saved nothing,
 * so absent can't be told from a choice.
 */
export const memoryUpdateModeOf = (
  charter: { readonly memoryUpdateMode?: MemoryUpdateMode | undefined } | undefined,
): MemoryUpdateMode => charter?.memoryUpdateMode ?? "review";

/** The share of a subscription limit, as a whole percent, at which new workers pause. */
export const PauseAtLimitPct = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));

/** The longest worker brief footer a workspace may keep; it goes into every brief and the charter. */
export const WORKER_BRIEF_FOOTER_MAX = 4000;

export const WorkerBriefFooter = Schema.String.check(Schema.isMaxLength(WORKER_BRIEF_FOOTER_MAX));

/** The thread kinds of a workspace that idle compaction may compact. */
export const IdleCompactKind = Schema.Literals(["orchestrator", "worker"]);
export type IdleCompactKind = typeof IdleCompactKind.Type;

/**
 * Where a worker runs when its spawn names no `sandbox`, where a provider offers worker machines:
 *
 * - `orchestrator`: on its orchestrator's own machine, as it always did.
 * - `shared`: on one of the orchestrator's shared machines, packed up to the cap.
 * - `own`: on a machine of its own.
 * - `dedicated`: on a machine of its own that carries one worker at a time, and no other while
 *   it is there.
 */
export const WorkerPackingDefault = Schema.Literals(["orchestrator", "shared", "own", "dedicated"]);
export type WorkerPackingDefault = typeof WorkerPackingDefault.Type;

/**
 * What heavy steps (a full check, a big build, a long test run) do on a machine several workers
 * share, when more of them ask for room at once than it holds:
 *
 * - `takeTurns`: the rest wait their turn and are told when it comes;
 * - `grow`: the machine is asked to hold the next size up while they run, and they take turns
 *   only if it can't.
 */
export const HeavySteps = Schema.Literals(["takeTurns", "grow"]);
export type HeavySteps = typeof HeavySteps.Type;

/** Who last set `heavySteps`, when, and why: shown beside the setting, so a person sees it. */
export const HeavyStepsSet = Schema.Struct({
  /** The value it was set to; the record says nothing once the setting no longer has it. */
  value: HeavySteps,
  by: Schema.Literals(["user", "orchestrator"]),
  /** Epoch ms. */
  at: Schema.Number,
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
});
export type HeavyStepsSet = typeof HeavyStepsSet.Type;

/** How many workers a workspace lets one machine carry: 1 to `WORKERS_PER_MACHINE_MAX`. */
export const WorkersPerMachine = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: WORKERS_PER_MACHINE_MAX }),
);

/**
 * What the user lets an orchestrator do. The one limit is how many workers run at once: what an
 * orchestrator spends, and for how long, is bounded by the user's provider, not by Gram.
 */
/**
 * More a user may want an orchestrator woken for: `progress` reports, `pullRequests` opening or
 * going back to work, and `checks` moving on a pull request (failing ones at once, the rest beside).
 */
export const DigestWakeAlso = Schema.Literals(["progress", "pullRequests", "checks"]);
export type DigestWakeAlso = typeof DigestWakeAlso.Type;

export const OrchestratorCharter = Schema.Struct({
  /**
   * The new items (reports that say what they learned, merges, answered questions, finished
   * threads) an automatic memory update waits for, alongside `memoryUpdateEveryHours`. Read both
   * through `memoryUpdateRuleOf`; with both absent, as in a new workspace, updates run only when
   * asked.
   */
  automaticDreamThreshold: Schema.optionalKey(AutomaticDreamThreshold),
  /**
   * How memory updates land; absent is review. Read it through `memoryUpdateModeOf`. New
   * workspaces start in Auto (`NEW_WORKSPACE_CHOICES`).
   */
  memoryUpdateMode: Schema.optionalKey(MemoryUpdateMode),
  /**
   * The hours an automatic memory update waits after the last began, alongside
   * `automaticDreamThreshold`. Read both through `memoryUpdateRuleOf`.
   */
  memoryUpdateEveryHours: Schema.optionalKey(MemoryUpdateEveryHours),
  /** Spawning beyond this asks the user first. */
  maxConcurrentWorkers: AtLeastOne,
  /**
   * Where a worker runs when its spawn names no `sandbox`. A missing value follows the provider's
   * default or shares a worker machine. Read it through `workerPackingOf`.
   */
  workerPacking: Schema.optionalKey(WorkerPackingDefault),
  /** The most workers on one machine here; it only lowers what the machine's provider allows. */
  workersPerMachine: Schema.optionalKey(WorkersPerMachine),
  /**
   * What heavy steps do on a shared machine when more ask for room than it holds. Absent is
   * `takeTurns`. The user sets it in Settings or on a proposal's card; the orchestrator may set it
   * itself (`heavy_steps`), which `heavyStepsSet` records. Read it through `heavyStepsOf`.
   */
  heavySteps: Schema.optionalKey(HeavySteps),
  heavyStepsSet: Schema.optionalKey(HeavyStepsSet),
  /**
   * When a subscription limit a new worker would run against reaches this share, `spawn_worker`
   * asks the user once whether to pause new workers until it resets. Absent never pauses.
   */
  pauseAtLimitPct: Schema.optionalKey(PauseAtLimitPct),
  /** Absent means `DEFAULT_AUTONOMY`; read it through `autonomyOf`. */
  autonomy: Schema.optionalKey(Autonomy),
  /** The mode workers start in; absent follows `orchestrationMode`. */
  workerMode: Schema.optionalKey(PermissionMode),
  /** The models a worker may be spawned on, the roster; absent allows the orchestrator's own only. */
  workerModels: Schema.optionalKey(Schema.Array(WorkerModel)),
  /**
   * Let the orchestrator spawn on models outside `workerModels` when none of them fits the work (or
   * a council needs a model the roster lacks): one a harness lists on the user's own login, or one
   * on a gateway profile a roster entry already uses, at high effort or below and Standard speed.
   * The roster stays the preferred models. Absent is off: the roster is the whole allow-list. New
   * workspaces start with it on (`newWorkspaceCharter`).
   */
  otherWorkerModels: Schema.optionalKey(Schema.Boolean),
  /** The model a new orchestrator opens on; absent follows `agents.defaultModel`. */
  orchestratorModel: Schema.optionalKey(ModelSlot),
  /**
   * The connectors every thread of the workspace gets, its orchestrator and workers alike; absent
   * gives each what its agent is configured with. Read it through `connectorSetOf`.
   */
  connectors: Schema.optionalKey(ConnectorSet),
  /**
   * The only sites, and the only Mac apps, this workspace's threads may act on with the user's
   * browser, in place of the user-wide lists (`agents.browserSites`, `agents.browserApps`); a list
   * absent or empty leaves the user-wide one. Plain strings, so a charter with an entry today's
   * rules refuse still loads; read them through `browserScope`, which drops those.
   */
  browserSites: Schema.optionalKey(Schema.Array(Schema.String)),
  browserApps: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Absent in migrated workspaces keeps the bot approval gate. */
  mergeReviewPolicy: Schema.optionalKey(MergeReviewPolicy),
  /** Only an explicit choice can opt new worker pull requests into default arming. */
  mergeDefault: Schema.optionalKey(Schema.Literals(["whenReady", "orchestrator"])),
  /** Advisory overlap exclusions: exact repo-relative paths, or basenames at any depth.
   * Absent uses lockfiles only; an empty array disables exclusions. */
  overlapIgnorePaths: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  /** Exact owner/repo overrides, confined to this workspace. */
  repoMergeReviewPolicies: Schema.optionalKey(RepoMergeReviewPolicies),
  /**
   * What wakes the orchestrator at once beyond what it must act on (`DigestWakeAlso`). Absent
   * wakes it only for that; the rest rides along on its next digest, or comes on its own after a
   * quiet while.
   */
  digestWakeAlso: Schema.optionalKey(Schema.Array(DigestWakeAlso)),
  /**
   * The user's standing instructions for this workspace's workers, which Gram appends to every
   * worker brief spawned here under a line saying whose they are. Absent or blank appends nothing;
   * read it through `briefFooterOf`.
   */
  workerBriefFooter: Schema.optionalKey(WorkerBriefFooter),
  /**
   * When a subscription limit stops a spawn (its account is at its limit, or the limit gates hold
   * or refuse it) and another worker model of the roster is clear of it, `spawn_worker` offers the
   * orchestrator those models with their notes. Never a silent swap. Absent is off; new
   * workspaces start with it on (`NEW_WORKSPACE_CHOICES`).
   */
  routeAtLimit: Schema.optionalKey(Schema.Boolean),
  /**
   * Watch the Actions runs of each workspace repo's default branch, and tell the orchestrator in its
   * digest when the branch turns red (with the pull requests merged since it was green) and when it
   * is green again (`packages/server/src/wakes/main-watch.ts`). Absent is off; new workspaces
   * start with it on (`NEW_WORKSPACE_CHOICES`).
   */
  watchDefaultBranch: Schema.optionalKey(Schema.Boolean),
  /**
   * The orchestrator may send a worker to run on a server signed in to, as a thread of a
   * workspace there under that server's rules (`send_worker`). Absent is off.
   */
  sendWork: Schema.optionalKey(Schema.Boolean),
  /**
   * Compact a large idle thread's context just before its prompt cache expires, so the next wake
   * starts from a summary rather than rewriting the whole conversation. Absent is on, by the user's
   * decision; read it through `idleCompactOf`.
   */
  idleAutoCompact: Schema.optionalKey(Schema.Boolean),
  /**
   * The thread kinds it covers; absent is both, by the user's decision: the orchestrator, and a
   * worker while it waits on a wake or monitor. `["orchestrator"]` leaves workers out. Read through
   * `idleCompactOf`.
   */
  idleAutoCompactKinds: Schema.optionalKey(Schema.Array(IdleCompactKind)),
  /**
   * Briefs the user approved, each started as a fresh worker on its schedule
   * (`packages/server/src/orchestration/routines.ts`). Absent or empty runs none.
   */
  routines: Schema.optionalKey(WorkspaceRoutines),
});
export type OrchestratorCharter = typeof OrchestratorCharter.Type;

/** A saved choice takes precedence over the provider's default within the allowed modes. */
export const workerPackingOf = (
  charter: Pick<OrchestratorCharter, "workerPacking"> | undefined,
  allowance?: WorkerPackingAllowance,
): WorkerPackingDefault => {
  const saved = charter?.workerPacking;
  if (allowance !== undefined && !sharingAllowed(allowance)) {
    if (allowance.modes.length === 0) return "orchestrator";
    return saved === "own" ? "own" : "dedicated";
  }
  if (saved === "dedicated" && allowance && !allowance.modes.includes("dedicated")) return "own";
  return saved ?? (allowance?.default === "dedicated" ? "dedicated" : "shared");
};

/**
 * What heavy steps do on a shared machine here: the workspace's choice, `takeTurns` when it made
 * none. `allowed` is the most a rule above the workspace (an organisation's) lets it choose; a
 * choice past it reads as the rule's.
 */
export const heavyStepsOf = (
  charter: Pick<OrchestratorCharter, "heavySteps"> | undefined,
  allowed: HeavySteps = "grow",
): HeavySteps => {
  const chosen = charter?.heavySteps ?? "takeTurns";
  return allowed === "takeTurns" ? "takeTurns" : chosen;
};

/** Who set `heavySteps` as it stands, when that was recorded: none once it was changed since. */
export const heavyStepsSetOf = (
  charter: Pick<OrchestratorCharter, "heavySteps" | "heavyStepsSet"> | undefined,
): HeavyStepsSet | undefined => {
  const set = charter?.heavyStepsSet;
  return set !== undefined && set.value === (charter?.heavySteps ?? "takeTurns") ? set : undefined;
};

/**
 * How many workers one machine carries here: what its provider says a machine of that size is for
 * (`WORKERS_PER_MACHINE_DEFAULT` when it says nothing), lowered by the workspace's own cap.
 */
export const workersPerMachineOf = (
  charter: Pick<OrchestratorCharter, "workersPerMachine"> | undefined,
  provider: number | undefined,
): number =>
  Math.max(
    1,
    Math.min(
      provider ?? WORKERS_PER_MACHINE_DEFAULT,
      charter?.workersPerMachine ?? WORKERS_PER_MACHINE_MAX,
    ),
  );

/** The workspace's worker brief footer, trimmed; `undefined` when there is none. */
export const briefFooterOf = (
  charter: Pick<OrchestratorCharter, "workerBriefFooter">,
): string | undefined => {
  const footer = charter.workerBriefFooter?.trim();
  return footer === undefined || footer === "" ? undefined : footer;
};

/** The kinds idle compaction covers where a workspace never chose: a worker only while it waits. */
export const IDLE_COMPACT_DEFAULT_KINDS: ReadonlyArray<IdleCompactKind> = [
  "orchestrator",
  "worker",
];

/**
 * Idle compaction as a workspace has it: on for its orchestrator, and its workers waiting on a wake
 * or monitor, unless the user says otherwise.
 */
export const idleCompactOf = (
  charter: Pick<OrchestratorCharter, "idleAutoCompact" | "idleAutoCompactKinds"> | undefined,
): { readonly enabled: boolean; readonly kinds: ReadonlyArray<IdleCompactKind> } => ({
  enabled: charter?.idleAutoCompact ?? true,
  kinds: charter?.idleAutoCompactKinds ?? IDLE_COMPACT_DEFAULT_KINDS,
});
/**
 * The charter's limits for a new workspace: nothing asks, and branch protection is what stands. A
 * new workspace's charter is this plus its models, from `newWorkspaceCharter`.
 */
export const DEFAULT_CHARTER: OrchestratorCharter = {
  maxConcurrentWorkers: 10,
  mergeReviewPolicy: "automatic",
  autonomy: "full",
};

/**
 * What a new workspace starts with on beside `DEFAULT_CHARTER`, kept out of it so a charter that
 * never wrote them down (one made before they existed) keeps them off: going beyond the roster,
 * offering models clear of a limit, watching the default branch's CI, and memory updates that
 * apply themselves (Auto). They run when asked: no schedule (`memoryUpdateRuleOf`).
 */
export const NEW_WORKSPACE_CHOICES: Pick<
  OrchestratorCharter,
  "otherWorkerModels" | "routeAtLimit" | "watchDefaultBranch" | "memoryUpdateMode"
> = {
  otherWorkerModels: true,
  routeAtLimit: true,
  watchDefaultBranch: true,
  memoryUpdateMode: "auto",
};

/** What a new workspace's orchestrator runs on until the user saves another: Claude's Opus, high effort. */
export const DEFAULT_ORCHESTRATOR_MODEL: ModelRef = {
  speed: "standard",
  agent: "claude",
  model: "opus",
  variant: "high",
};

/**
 * What a new workspace's orchestrator opens on with nothing saved, by what is installed: Claude's
 * Opus at high (`DEFAULT_ORCHESTRATOR_MODEL`) wherever Claude Code is, or nothing has listed yet;
 * on a machine with Codex alone, the recommendation's Lead on Codex (Sol at high), so a Codex-only
 * workspace never starts on a Claude orchestrator.
 */
export const defaultOrchestratorModel = (
  available: AvailableModels = {},
  table: RecommendationTable = RECOMMENDED,
): ModelRef => {
  if (setupOf(available) !== "codex") return DEFAULT_ORCHESTRATOR_MODEL;
  return (
    resolveTier(table, { tier: "lead", agent: "codex" }, available)?.ref ??
    DEFAULT_ORCHESTRATOR_MODEL
  );
};

/**
 * The roster a new workspace starts with while the recommended setup is on and none is saved: each
 * tier once, Scoped the default, every entry carrying its tier's note.
 */
export const RECOMMENDED_ROSTER: ReadonlyArray<WorkerModel> = [
  { tier: "scoped", default: true },
  { tier: "lead" },
  { tier: "top" },
  { tier: "cheap" },
];

/** What a new workspace's roster starts as: the app's saved one, else none. */
export interface NewWorkspaceModels {
  /** `agents.workerModels`; absent or empty, workers run on the orchestrator's model. */
  readonly workerModels?: ReadonlyArray<WorkerModel> | undefined;
  /** What this machine's harnesses list, for the orchestrator's default (`defaultOrchestratorModel`). */
  readonly available?: AvailableModels | undefined;
  /**
   * The recommended setup is on: the orchestrator follows Lead and, with no roster saved, the
   * roster is `RECOMMENDED_ROSTER`.
   */
  readonly recommended?: boolean | undefined;
}

/**
 * The charter a new workspace is made with: `DEFAULT_CHARTER` and `NEW_WORKSPACE_CHOICES`, workers in Auto (Bypass on a
 * harness with no Auto), the orchestrator model and the roster. Only a profile the user picked is
 * ever stored on an entry: a Codex entry with none is put on a gateway that can run it
 * each time the server reads the roster (`bindGateway`), so one made usable later takes it up.
 */
export const newWorkspaceCharter = (saved: NewWorkspaceModels): OrchestratorCharter => {
  const own = saved.workerModels ?? [];
  const roster = own.length === 0 && saved.recommended === true ? RECOMMENDED_ROSTER : own;
  return {
    ...DEFAULT_CHARTER,
    workerMode: "auto",
    orchestratorModel:
      saved.recommended === true ? { tier: "lead" } : defaultOrchestratorModel(saved.available),
    ...(roster.length === 0 ? {} : { workerModels: roster }),
    ...NEW_WORKSPACE_CHOICES,
  };
};

/** The autonomy a charter grants, with the default for one that doesn't say. */
export const autonomyOf = (charter: Pick<OrchestratorCharter, "autonomy">): Autonomy =>
  charter.autonomy ?? DEFAULT_AUTONOMY;

export const mergesWhenReadyByDefault = (charter: OrchestratorCharter): boolean =>
  charter.mergeDefault === "whenReady" && autonomyOf(charter) === "full";

/** A group of features as it is stored: its members, and the stage somebody set for the whole. */
export const FeatureGroup = Schema.Struct({
  features: Schema.Array(Schema.String),
  stage: Schema.optionalKey(FeatureStage),
});
export type FeatureGroup = typeof FeatureGroup.Type;

export const LockCapacity = Schema.Int.check(Schema.isGreaterThan(0));

const LockRequest = Schema.Struct({
  threadId: ThreadId,
  id: Schema.String,
  queuedAtRelease: Schema.optionalKey(Schema.Int),
  priority: Schema.Int,
});
const LockGrant = Schema.Struct({
  ...LockRequest.fields,
  priority: Schema.optionalKey(Schema.Int),
});

/** A workspace semaphore. The queue is in grant order. A pending grant still owes a wake. */
export const ResourceLock = Schema.Struct({
  name: ResourceName,
  capacity: Schema.optionalKey(LockCapacity),
  holders: Schema.Array(ThreadId),
  releases: Schema.Int,
  queue: Schema.optionalKey(Schema.Array(LockRequest)),
  pending: Schema.optionalKey(Schema.Array(LockGrant)),
  bindings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ threadId: ThreadId, jobId: Schema.String })),
  ),
});
export type ResourceLock = typeof ResourceLock.Type;

/**
 * The most a shared project lets the workspaces made from it do, by charter field. It only narrows
 * (`narrowedCharter`): one field left out limits nothing.
 */
export const SharedLimits = Schema.Struct({
  autonomy: Schema.optionalKey(Autonomy),
  workerMode: Schema.optionalKey(PermissionMode),
  sendWork: Schema.optionalKey(Schema.Literal(false)),
  connectors: Schema.optionalKey(Schema.Struct({ allow: Schema.Array(Schema.String) })),
  mergeReviewPolicy: Schema.optionalKey(MergeReviewPolicy),
  /** By `owner/repo`; a repository it doesn't name follows `mergeReviewPolicy`. */
  repoMergeReviewPolicies: Schema.optionalKey(Schema.Record(Schema.String, MergeReviewPolicy)),
  browserSites: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  browserApps: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  overlapIgnorePaths: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});
export type SharedLimits = typeof SharedLimits.Type;

/** What a workspace of a shared project follows until its owner changes it, by charter field. */
export const SharedDefaults = Schema.Struct({
  workerModels: Schema.optionalKey(Schema.Array(WorkerModel)),
  otherWorkerModels: Schema.optionalKey(Schema.Boolean),
  watchDefaultBranch: Schema.optionalKey(Schema.Boolean),
  routeAtLimit: Schema.optionalKey(Schema.Boolean),
  idleAutoCompact: Schema.optionalKey(Schema.Boolean),
});
export type SharedDefaults = typeof SharedDefaults.Type;

/** The shared project a workspace is part of, as the embedding app last set it. */
export const WorkspaceShared = Schema.Struct({
  id: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  /** One line: agents are told it in Gram's own lines. */
  name: Schema.NonEmptyString.check(
    Schema.isMaxLength(200),
    Schema.isPattern(/^[^\p{Cc}\u2028\u2029]+$/u),
  ),
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  limits: SharedLimits,
  defaults: SharedDefaults,
  /** Its keepers' standing instructions, put into every worker brief before the workspace's own. */
  footer: Schema.optionalKey(WorkerBriefFooter),
});
export type WorkspaceShared = typeof WorkspaceShared.Type;

/** The most pieces of work What's next holds, and how few of them make it worth filling up. */
export const NEXT_ITEMS_MAX = 5;
export const NEXT_ITEMS_LOW = 3;
export const NEXT_TITLE_MAX = 80;
export const NEXT_WHY_MAX = 300;
export const NEXT_LINE_MAX = 200;

/**
 * A piece of work the orchestrator has ready for the user to start: what it is, what it gives them
 * and how big it is, with what it would clash with and what it needs from them first, if anything.
 */
export const NextItem = Schema.Struct({
  title: Schema.NonEmptyString.check(Schema.isMaxLength(NEXT_TITLE_MAX)),
  why: Schema.NonEmptyString.check(Schema.isMaxLength(NEXT_WHY_MAX)),
  size: Schema.Literals(["small", "medium", "large"]),
  clashes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(NEXT_LINE_MAX))),
  needs: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(NEXT_LINE_MAX))),
});
export type NextItem = typeof NextItem.Type;

/** A workspace with its charter and pause, as it is stored and listed. */
export const WorkspaceState = Schema.Struct({
  resourceLocks: Schema.optionalKey(Schema.Array(ResourceLock)),
  workspace: Workspace,
  /**
   * The person whose workspace this is, by the subject the embedding app signs them in as: only
   * they, their agents and the server's own work change it or act on its threads. Absent: anyone's.
   * Only the embedding app sets it, as it sets `shared`.
   */
  owner: Schema.optionalKey(Schema.String),
  shared: Schema.optionalKey(WorkspaceShared),
  charter: OrchestratorCharter,
  /** Each feature's stage by its slug; a feature nobody has staged has no entry. */
  stages: Schema.optionalKey(Schema.Record(Schema.String, FeatureStage)),
  /** Features run as one effort, by the group's slug, each with the stage of the whole. */
  groups: Schema.optionalKey(Schema.Record(Schema.String, FeatureGroup)),
  /** What the orchestrator has ready to start, best first, as of `at` (`suggest_next`). */
  next: Schema.optionalKey(Schema.Struct({ items: Schema.Array(NextItem), at: Schema.Number })),
  paused: Schema.optionalKey(OrchestrationPause),
  /**
   * Features the user paused, by slug, in the order they were paused: the orchestrator isn't woken
   * for their workers, doesn't message them and spawns none for them until the user resumes.
   */
  pausedFeatures: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * The projects its orchestrator's folders were for before they changed, until its machine has
   * the folders of those it covers now.
   */
  foldersBehind: Schema.optionalKey(Schema.Array(ProjectId)),
});
export type WorkspaceState = typeof WorkspaceState.Type;

/** A workspace, or a project whose one-project workspace is made the first time it is named. */
export const TaskTarget = Schema.Union([
  Schema.Struct({ workspaceId: WorkspaceId }),
  Schema.Struct({ projectId: ProjectId }),
]);
export type TaskTarget = typeof TaskTarget.Type;

/**
 * A workspace a thread can join as a worker of its orchestrator, with
 * the names of the thread's repos joining it would add, which the user's click consents to.
 */
export const JoinTarget = Schema.Struct({
  workspaceId: WorkspaceId,
  name: Schema.String,
  adds: Schema.Array(Schema.String),
});
export type JoinTarget = typeof JoinTarget.Type;

/** ⌘N's New task: what the user wants done, for a workspace's orchestrator. */
export const StartTaskInput = Schema.Struct({
  target: TaskTarget,
  input: UserInput,
  /** The draft `input`'s attachments were staged under, as `thread.create` takes it. */
  draftId: Schema.optionalKey(DraftId),
  /**
   * The autonomy a workspace made for a `projectId` target starts at, the user's pick on the draft;
   * absent is `DEFAULT_CHARTER`'s. A workspace that already exists keeps its own.
   */
  autonomy: Schema.optionalKey(Autonomy),
  /**
   * The orchestrator's model as the user picked it on the draft; absent keeps the workspace's. A
   * workspace without a running orchestrator opens it on this and keeps it as its orchestrator
   * model; a running one on another model moves to it first (`orchestrator.switch`), and the task
   * waits in its queue for the new session.
   */
  orchestrator: Schema.optionalKey(ModelRef),
  /** Models shown by task preflight. A changed selection refuses rather than silently switching. */
  selection: Schema.optionalKey(SupportedTaskModelSelection),
});
export type StartTaskInput = typeof StartTaskInput.Type;
