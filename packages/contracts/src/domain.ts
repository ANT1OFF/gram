import { ProjectLocalCheck } from "./project-local-check.ts";
export {
  ProjectLocalCheck,
  ProjectCheckPreparation,
  DEFAULT_LOCAL_CHECK_TIMEOUT_MS,
} from "./project-local-check.ts";
import * as Schema from "effect/Schema";
import {
  LimitCleared,
  LimitWait,
  MachineIncident,
  MachineMove,
  THREAD_ERROR_TEXT_MAX,
  ThreadError,
} from "./agent-failure.ts";
import { BabysitState, HumanReviewNotice, ReviewNotice } from "./babysit.ts";
import { BranchedAt, ForkedFrom } from "./thread-origin.ts";
import { CodexHome } from "./codex-home.ts";
import { ThreadMoveFields } from "./session-carry.ts";
import { DocId } from "./docs.ts";
import { ConversationRef, OwnedConversation } from "./conversations.ts";
import { ScreenContext } from "./companion-awareness.ts";
import { SavedWork } from "./saved-work.ts";
import { ChecksRollup, PrState } from "./git.ts";
import { HostId, LabelId, ProfileId, ProjectId, ThreadId, TurnId, WorkspaceId } from "./ids.ts";
import { InputAuthor, WordsFields } from "./thread-words.ts";
import {
  MessageOrigin,
  OrchestrationDigest,
  PrWatchSeen,
  SpawnedBy,
  ThreadRole,
  HANDOFF_NOTE_MAX_CHARS,
  SwitchNoteMode,
} from "./orchestration.ts";
import { NumberGoal } from "./number-goal.ts";
import { LockWait, WorkerJob } from "./worker-job.ts";
import { AllowElsewhereFields, RequestFields } from "./request-fields.ts";
import { RunWatch } from "./run-watch.ts";
import { ReviewVerdict } from "./review.ts";
import { CompactionActivity, ThreadStatus } from "./thread-status.ts";
import { ThreadWorktreeHook } from "./worktree-hooks.ts";

import { AgentKind } from "./agent-kind.ts";
import { ProfileFallback } from "./profile-fallback.ts";
import { ReasoningVariant } from "./reasoning-variant.ts";
export { AgentKind };

/** Claude's permission modes. `dontAsk` is SDK-only but can arrive in a `setMode` suggestion. */
export const PermissionMode = Schema.Literals([
  "default",
  "acceptEdits",
  "plan",
  "auto",
  "bypassPermissions",
  "dontAsk",
]);
export type PermissionMode = typeof PermissionMode.Type;

/** Reasoning efforts, lowest first; a gateway takes `max` only on `/responses` (see `gatewayEfforts`). */
export { ReasoningVariant };

/** Provider processing speed, independent of reasoning effort. */
export const SpeedMode = Schema.Literals(["standard", "fast"]);
export type SpeedMode = typeof SpeedMode.Type;

/** Last CLI report, not a promise of provider latency or entitlement. */
export const SpeedState = Schema.Struct({
  speed: Schema.Literals(["standard", "fast", "unknown"]),
  detail: Schema.optionalKey(Schema.String),
});
export type SpeedState = typeof SpeedState.Type;

/** What a thread runs on: agent + optional gateway profile + model + reasoning variant. */
export const ModelRef = Schema.Struct({
  agent: AgentKind,
  model: Schema.String,
  profileId: Schema.optionalKey(ProfileId),
  variant: Schema.optionalKey(ReasoningVariant),
  /** Absent: the CLI's own preference stands. A choice made in a picker sets it, Standard by default. */
  speed: Schema.optionalKey(SpeedMode),
});
export type ModelRef = typeof ModelRef.Type;

/**
 * What an explicitly configured LiteLLM metadata catalog says beyond the ids in `/models`.
 * Every field is as declared there; an absent one is undeclared, not false.
 */
export const GatewayModelInfo = Schema.Struct({
  /** LiteLLM's mode: `chat`, `embedding`, `ocr`, `rerank`, `audio_speech`, … */
  mode: Schema.optionalKey(Schema.String),
  deprecated: Schema.optionalKey(Schema.Boolean),
  /** Refused to an ordinary key (403 "is restricted for this API key"). */
  restricted: Schema.optionalKey(Schema.Boolean),
  /** Takes function tools, which an agent can't work without. */
  tools: Schema.optionalKey(Schema.Boolean),
  reasoning: Schema.optionalKey(Schema.Boolean),
  /** Whether it takes `none`, `xhigh` and `max` as efforts. */
  noneEffort: Schema.optionalKey(Schema.Boolean),
  xhighEffort: Schema.optionalKey(Schema.Boolean),
  maxEffort: Schema.optionalKey(Schema.Boolean),
  /** Whether the gateway serves the provider's hosted web search on it. */
  webSearch: Schema.optionalKey(Schema.Boolean),
  maxInputTokens: Schema.optionalKey(Schema.Int),
});
export type GatewayModelInfo = typeof GatewayModelInfo.Type;

/** USD per million tokens, as the gateway's own model list states it; never a bill. */
export const GatewayModelPrice = Schema.Struct({
  input: Schema.Number,
  /** Input served from the provider's prompt cache; absent means it is billed as input. */
  cachedInput: Schema.optionalKey(Schema.Number),
  output: Schema.Number,
});
export type GatewayModelPrice = typeof GatewayModelPrice.Type;

export const GatewayModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contextWindow: Schema.optionalKey(Schema.Int),
  variants: Schema.optionalKey(Schema.Array(ReasoningVariant)),
  info: Schema.optionalKey(GatewayModelInfo),
  /** Short-context list prices from the gateway's `/models`, when it lists any. */
  price: Schema.optionalKey(GatewayModelPrice),
});
export type GatewayModel = typeof GatewayModel.Type;

/**
 * A gateway with its own conventions beyond the OpenAI-style `/models`: `openrouter` serves every
 * maker's models under `<maker>/<model>` ids, so each agent is offered only its maker's. `xai` is
 * xAI's own API, which serves Grok on `/responses` and chat completions but not `/v1/messages`.
 */
export const GatewayKind = Schema.Literals(["openrouter", "xai"]);
export type GatewayKind = typeof GatewayKind.Type;

export const GatewayProfile = Schema.Struct({
  id: ProfileId,
  name: Schema.String,
  baseURL: Schema.String,
  /** Absent: a LiteLLM-style gateway, every model offered to every agent. */
  kind: Schema.optionalKey(GatewayKind),
  /**
   * Reference to the stored key (Electron `safeStorage`); never the key itself. Server-owned: `""`
   * until `profiles.setKey` stores a key, then `profile:<id>`. A client-supplied value is ignored on
   * upsert; clients show "key set" when it's non-empty.
   */
  keyRef: Schema.String,
  models: Schema.Array(GatewayModel),
  /** Optional metadata endpoint explicitly configured by the user; never receives credentials. */
  modelCatalogURL: Schema.optionalKey(Schema.String),
  default: Schema.optionalKey(Schema.Boolean),
  /**
   * The model Gram's own small jobs run on, such as naming a thread: a cheap, quick one. A
   * gateway model id, not necessarily one of `models`; absent means {@link helperChoice}'s default.
   */
  helperModel: Schema.optionalKey(Schema.String),
  /** Reasoning effort sent with `helperModel`; absent leaves the model at its own default. */
  helperEffort: Schema.optionalKey(ReasoningVariant),
  /** Explicit helper data consent, bound to the exact endpoint the user reviewed. */
  helperContext: Schema.optionalKey(
    Schema.Struct({
      baseURL: Schema.String,
      scope: Schema.Literals(["opening", "conversation"]),
    }),
  ),
  /**
   * What a helper job falls back to when `helperModel` times out, is rate-limited or answers
   * garbage; absent means {@link helperFallbackChoice}'s default, `null` means no fallback.
   */
  helperFallback: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({ model: Schema.String, effort: Schema.optionalKey(ReasoningVariant) }),
    ),
  ),
});
export type GatewayProfile = typeof GatewayProfile.Type;

/** A key or a recognised hostname never grants permission to send conversation context. */
export const helperContextAllowed = (profile: GatewayProfile, kind: string): boolean =>
  profile.helperContext?.baseURL === profile.baseURL &&
  (profile.helperContext.scope === "conversation" || kind === "title");

const CONVERSATION_MODES: ReadonlySet<string> = new Set(["chat", "responses"]);

const NOT_FOR_AGENTS =
  /embed|rerank|ocr|document-ai|whisper|transcri|tts|speech|realtime|image|dall-e|moderation|^fusion/i;

/**
 * Whether an agent can run on a gateway model, so the pickers offer it: a conversation model that
 * takes tools, isn't deprecated, and isn't restricted to privileged keys. Only what the gateway's
 * catalog declares counts; without one, the id decides.
 */
export const gatewayModelUsable = (model: GatewayModel): boolean => {
  const info = model.info;
  if (info === undefined) return !NOT_FOR_AGENTS.test(model.id);
  if (info.mode !== undefined && !CONVERSATION_MODES.has(info.mode)) return false;
  return info.deprecated !== true && info.restricted !== true && info.tools !== false;
};

/** A synthetic gateway profile on a reserved host, for tests and examples. */
export const EXAMPLE_GATEWAY = {
  id: ProfileId.make("example"),
  name: "Example gateway",
  baseURL: "https://gateway.example.invalid/v1",
} as const;

/**
 * The model provider id Codex reaches a gateway under, so model refs read `gram/<model>`. A
 * thread's launch overrides use it, so they land on the same entry rather than beside it.
 */
export const GATEWAY_PROVIDER_ID = "gram";

/**
 * What helper jobs run on when the profile lists it and the user picked nothing else: a
 * recommended small model. Its name makes no data-residency or privacy promise.
 */
export const DEFAULT_HELPER = { model: "claude-haiku-5.5-eu", effort: "high" } as const satisfies {
  readonly model: string;
  readonly effort: ReasoningVariant;
};

/** A helper job's model, and the effort to ask for; an absent effort sends none. */
export interface HelperChoice {
  readonly model: string;
  readonly effort?: ReasoningVariant | undefined;
}

/**
 * The model a profile's helper jobs run on: the user's pick with their effort, else
 * {@link DEFAULT_HELPER} when the gateway lists it, else the first model. An effort is only ever
 * sent with a model known to take one, since Gemini answers the parameter with a 400.
 */
export const helperChoice = (
  profile: Pick<GatewayProfile, "models" | "helperModel" | "helperEffort">,
): HelperChoice | undefined => {
  if (profile.helperModel !== undefined) {
    return { model: profile.helperModel, effort: profile.helperEffort };
  }
  const usable = profile.models.filter(gatewayModelUsable);
  if (usable.some((model) => model.id === DEFAULT_HELPER.model)) return DEFAULT_HELPER;
  const first = usable[0];
  return first === undefined ? undefined : { model: first.id };
};

/**
 * The fallback when the profile lists it and the user picked nothing else: Luna, on another
 * vendor's route, so an outage or cooldown doesn't stop the helpers. The user must
 * assess both providers before allowing context; model ids grant no residency guarantees.
 */
export const DEFAULT_HELPER_FALLBACK = {
  model: "gpt-6-luna",
  effort: "high",
} as const satisfies HelperChoice;

/**
 * The model a profile's helper jobs fall back to: the user's pick, none when they chose none, else
 * {@link DEFAULT_HELPER_FALLBACK} when the gateway lists it and it isn't the primary.
 */
export const helperFallbackChoice = (
  profile: Pick<GatewayProfile, "models" | "helperModel" | "helperEffort" | "helperFallback">,
): HelperChoice | undefined => {
  if (profile.helperFallback === null) return undefined;
  if (profile.helperFallback !== undefined) return profile.helperFallback;
  const primary = helperChoice(profile);
  return profile.models.some(
    (model) => model.id === DEFAULT_HELPER_FALLBACK.model && gatewayModelUsable(model),
  ) && primary?.model !== DEFAULT_HELPER_FALLBACK.model
    ? DEFAULT_HELPER_FALLBACK
    : undefined;
};

export const Label = Schema.Struct({
  id: LabelId,
  name: Schema.String,
  /** Hex colour literal. */
  color: Schema.String,
});
export type Label = typeof Label.Type;

export const Project = Schema.Struct({
  id: ProjectId,
  /** Absolute path the user opened. */
  root: Schema.String,
  name: Schema.String,
  /** `git rev-parse --show-toplevel` of `root`; absent outside a repo. */
  repoRoot: Schema.optionalKey(Schema.String),
  /**
   * The identity of the repository's `origin` (as `Checkout.cloneIdentity`) when the project was
   * added, or when a project added before it was recorded was first loaded. Which repository the
   * project is goes by it, never by the origin its git config names later. Absent outside a repo.
   */
  originIdentity: Schema.optionalKey(Schema.String),
  localCheck: Schema.optionalKey(ProjectLocalCheck),
  /** Opaque identity of the complete stored recipe, including unreadable contents. */
  localCheckRevision: Schema.optionalKey(Schema.String),
  /** Read-only diagnostic; an invalid stored gate is unavailable, never OFF. */
  localCheckUnavailable: Schema.optionalKey(Schema.String),
  bookmarked: Schema.Boolean,
  /**
   * Whether the user trusts the folder's own agent settings and scripts (`.claude/`, `.mcp.json`,
   * `.gram/scripts.json`). Asked once, when the folder is added, or on its row the first time it
   * brings any; absent when it never was. An absent answer for a folder that brings any of them
   * reads as `untrusted`.
   */
  folderTrust: Schema.optionalKey(Schema.Literals(["trusted", "untrusted"])),
  /** Epoch ms; absent if never opened (e.g. bookmarked only). Drives the recents list. */
  lastOpenedAt: Schema.optionalKey(Schema.Number),
});
export type Project = typeof Project.Type;

export const CheckoutKind = Schema.Literals(["main", "worktree"]);
export type CheckoutKind = typeof CheckoutKind.Type;

export const Checkout = Schema.Struct({
  kind: CheckoutKind,
  path: Schema.String,
  /**
   * The machine `path` is on (`hosts.ts`). Absent means this machine, as for every checkout
   * written before hosts existed; only a checkout on another machine records one.
   */
  hostId: Schema.optionalKey(HostId),
  branch: Schema.optionalKey(Schema.String),
  /** Base branch the worktree was created from. */
  base: Schema.optionalKey(Schema.String),
  /** The main checkout's repo root for a worktree; equal to `path` or omitted for main. */
  repoRoot: Schema.optionalKey(Schema.String),
  /**
   * The identity of the `origin` (transport, host, port, account, path) of the repository a
   * worktree was made from, recorded here as Gram made it: on another machine, of the clone made
   * there, which its host is asked only to confirm; on this one, of its repository's origin. A
   * worker's ownership of a PR goes by it, never by the origin its git config names later.
   * Absent on a checkout made before it was recorded.
   */
  cloneIdentity: Schema.optionalKey(Schema.String),
  /**
   * The tree is someone else's: a pull request's head from another repository. Nothing of the main
   * checkout's (`.worktreeinclude` files, permission rules) was copied in, its own agent settings
   * aren't loaded, and its tracked rules are never offered back to the main checkout.
   */
  untrusted: Schema.optionalKey(Schema.Boolean),
  /**
   * Gram created this branch when it made the worktree (`git worktree add -b`), and no branch of
   * that name was here, in this clone's copy of `origin`, or at `origin` itself when asked then
   * (an answer that didn't come counts as there), so it is the thread's own, not a
   * colleague's or a pull request's. Absent for a branch checked out as it was, or one made after
   * a branch of that name the remote already had.
   */
  branchMade: Schema.optionalKey(Schema.Literal(true)),
  /** A checkout physically created by Gram, with the revision as it was created. */
  worktreeSetup: Schema.optionalKey(
    Schema.Struct({
      generation: Schema.String,
      revision: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type Checkout = typeof Checkout.Type;

export { CompactionActivity, ThreadStatus };

/** The status-derived sidebar groups. Pinned / Parked come from thread flags instead. */
export const SidebarGroup = Schema.Literals(["needsYou", "working", "idle", "settled"]);
export type SidebarGroup = typeof SidebarGroup.Type;

/**
 * Settled once ended or marked completed. Needs-you and working still win over `completedAt`, so a
 * completed thread that resumes and asks for approval isn't hidden. A stopped babysit needs you.
 */
export const sidebarGroup = ({
  status,
  completedAt,
  babysit,
}: {
  readonly status: ThreadStatus;
  readonly completedAt?: number | undefined;
  readonly babysit?: { readonly phase: BabysitState["phase"] } | undefined;
}): SidebarGroup => {
  if (babysit?.phase === "stopped" && (status === "idle" || status === "cold")) return "needsYou";
  switch (status) {
    case "needsApproval":
    case "needsInput":
    case "error":
      return "needsYou";
    case "starting":
    case "running":
      return "working";
    case "ended":
      return "settled";
    case "idle":
    case "cold":
      return completedAt === undefined ? "idle" : "settled";
  }
};

/** At most one label per thread; an array so the cap can be lifted without a wire change. */
export const ThreadLabels = Schema.Array(LabelId).check(Schema.isMaxLength(1));
export type ThreadLabels = typeof ThreadLabels.Type;

/** A PR the thread follows (`pr_bind`); drives the sidebar badge and CI monitoring. */
/** The most pull requests a merge intent waits on. */
export const MERGE_AFTER_MAX = 8;

/**
 * `merge_when_ready`: squash (or merge, or rebase) the bound PR once the review bot's approval is on
 * its exact head, its required checks are green and GitHub would merge it, pinned to that head.
 * `after` and `hold` keep it waiting beyond that, which is how an orchestrator keeps a merge off
 * `main` until a release has shipped what is there.
 */
export const MergeIntent = Schema.Struct({
  method: Schema.Literals(["squash", "merge", "rebase"]),
  /** Pull requests that must have merged first. */
  after: Schema.optionalKey(
    Schema.Array(Schema.Struct({ repo: Schema.String, number: Schema.Int })).check(
      Schema.isMaxLength(MERGE_AFTER_MAX),
    ),
  ),
  /** Held until cleared, and why. */
  hold: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  /**
   * `agent` when the hold waits on an agent's work (a review bot's re-review, another worker's
   * change). Absent: it waits on a person.
   */
  holdWaitsOn: Schema.optionalKey(Schema.Literal("agent")),
  /** Epoch ms `hold` was set to what it says now; absent on holds set before this was kept. */
  heldAt: Schema.optionalKey(Schema.Number),
  /** Who set `after` and `hold`: a worker can't lift what its orchestrator set. */
  heldBy: Schema.optionalKey(Schema.Literals(["orchestrator", "thread"])),
  /**
   * `autonomy`: no card was raised, since the workspace's autonomy is `full`, which is asked again
   * before merging. `user`: the user approved it on a card.
   */
  allowedBy: Schema.Literals(["user", "autonomy"]),
  /**
   * Per-call user approval provenance. An intent without it cannot waive maintenance cards.
   * Written only by the merge tool after an actual card, never inferred from binding or ownership.
   */
  userAuthorization: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      callerId: ThreadId,
      threadId: ThreadId,
      workspaceId: WorkspaceId,
      repo: Schema.String,
      number: Schema.Int,
      method: Schema.Literals(["squash", "merge", "rebase"]),
      /** Maintenance was delegated; recheck that delegation at launch. */
      reused: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /**
   * What a `user` approval covers, as its card named it: the PR's head and base when asked, and
   * whether the head is on a fork (`headRepo`, when GitHub named it). A fork's head is pinned: a new
   * push to it is merged or checked only once the user approves again. Every approval is pinned to
   * `baseRef`: a retarget asks again. Absent on `autonomy`, which rechecks ownership at launch, and
   * on approvals recorded before this was, which ask again.
   */
  approved: Schema.optionalKey(
    Schema.Struct({
      head: Schema.String,
      baseRef: Schema.String,
      fork: Schema.Boolean,
      headRepo: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Epoch ms. */
  setAt: Schema.Number,
  /** The head a merge was refused on; it is tried again once the head moves. */
  failedOn: Schema.optionalKey(Schema.String),
  /**
   * Set only on an intent Gram armed by default (stage 3 of merge-by-default): the id of the
   * `defaultArmed` merge decision that allows it. A launch needs that decision still standing, and
   * a stop or decline on the pull request takes the intent away.
   */
  defaultAuthorization: Schema.optionalKey(Schema.String),
});
export type MergeIntent = typeof MergeIntent.Type;

/** Why an armed merge that looks ready hasn't happened yet: beside the intent, which is approved. */
export const MergeWaiting = Schema.Struct({
  why: Schema.String,
  /** Epoch ms it started waiting for this. */
  since: Schema.Number,
  /** The thread was told. */
  told: Schema.optionalKey(Schema.Literal(true)),
});
export type MergeWaiting = typeof MergeWaiting.Type;

/** The most people's reviews a `MonitorMark` remembers; older ones fall off the front. */
export const MONITOR_MARK_REVIEWS_MAX = 32;

/** The most people's comments a `MonitorMark` remembers; twice what a badge lists. */
export const MONITOR_MARK_COMMENTS_MAX = 64;

/** The most comment wakes a `MonitorMark` remembers: a day's worth at the cap. */
export const MONITOR_MARK_COMMENT_WAKES_MAX = 32;

/**
 * What a PR's monitors last saw of it, kept with the binding so the first look after a restart
 * compares against it: without it, that look is only a baseline, and a CI settle, a bot round or a
 * person's review that landed while the app was down would never be told.
 */
export const MonitorMark = Schema.Struct({
  head: Schema.optionalKey(Schema.String),
  /** The CI monitor's rollup (every check). */
  ci: Schema.optionalKey(ChecksRollup),
  /** `ci` was failing with a failed run still going (`PrStatus.failedRunInProgress`). */
  ciRunning: Schema.optionalKey(Schema.Literal(true)),
  /** The review monitor's: the required checks, the verdict on `head` and the merge state. */
  checks: Schema.optionalKey(ChecksRollup),
  /** `checks` were failing with a failed run still going (`PrStatus.failedRunInProgress`). */
  checksRunning: Schema.optionalKey(Schema.Literal(true)),
  verdict: Schema.optionalKey(ReviewVerdict),
  mergeState: Schema.optionalKey(Schema.String),
  /** The latest bot summary review, whose successor is a new round. */
  reviewId: Schema.optionalKey(Schema.String),
  /** The reviews were read, so no `reviewId` means the bot hadn't reviewed yet. */
  reviewsRead: Schema.optionalKey(Schema.Boolean),
  /** People's reviews already seen, by id, newest last. */
  humanReviews: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMaxLength(MONITOR_MARK_REVIEWS_MAX)),
  ),
  /**
   * People's comments handled after `commentsFloor`, by id and when each was posted: delivered to
   * the thread, or passed over as a bot's, a Gram thread's own or an untrusted author's.
   */
  comments: Schema.optionalKey(
    Schema.Array(
      Schema.Union([Schema.String, Schema.Struct({ id: Schema.String, at: Schema.String })]),
    ).check(Schema.isMaxLength(MONITOR_MARK_COMMENTS_MAX)),
  ),
  /**
   * What is old: a comment at or before it never wakes the thread, whatever `comments` forgot. It
   * stays a little behind the newest handled, so one GitHub lists late with an earlier time still
   * counts, and every comment handled after it is in `comments`.
   */
  commentsFloor: Schema.optionalKey(Schema.Struct({ at: Schema.String, id: Schema.String })),
  /** When comments last woke the thread, epoch ms, oldest first: the rate limit survives a restart. */
  commentWakes: Schema.optionalKey(
    Schema.Array(Schema.Number).check(Schema.isMaxLength(MONITOR_MARK_COMMENT_WAKES_MAX)),
  ),
});
export type MonitorMark = typeof MonitorMark.Type;

/** The most PRs one PR may be declared to depend on. */
export const MAX_PR_DEPENDENCIES = 4;

/**
 * A PR the bound one depends on (`depends_on`): its thread is woken when it merges, is closed or
 * gets a new push, and `merge_when_ready` waits for it to merge first unless `mergeAfter` is false.
 */
export const PrDependency = Schema.Struct({
  /** `owner/repo`. */
  repo: Schema.String,
  number: Schema.Int,
  /** Who declared it: a worker can't drop, or stop merging after, what its orchestrator declared. */
  setBy: Schema.Literals(["orchestrator", "thread"]),
  /** Epoch ms. */
  setAt: Schema.Number,
  /** `merge_when_ready` needn't wait for it. */
  mergeAfter: Schema.optionalKey(Schema.Literal(false)),
  /** What its watch last saw, which its next events are measured from; absent before a look. */
  seen: Schema.optionalKey(PrWatchSeen),
});
export type PrDependency = typeof PrDependency.Type;

export const BoundPr = Schema.Struct({
  /** `owner/repo`. */
  repo: Schema.String,
  number: Schema.Int,
  /** Queue a message into the thread when checks settle. */
  monitor: Schema.Boolean,
  /**
   * Queue one structured review notice when a bot round lands or the verdict or merge state changes;
   * a CI settle joins the same notice.
   */
  reviewMonitor: Schema.optionalKey(Schema.Boolean),
  /** What its monitors last saw; absent until one has looked. */
  seen: Schema.optionalKey(MonitorMark),
  /** Merge it once it is ready (`merge_when_ready`); absent when nobody asked. */
  mergeWhenReady: Schema.optionalKey(MergeIntent),
  /** What that merge waits for now; absent when it is merging or a blocker of the PR says why. */
  mergeWaiting: Schema.optionalKey(MergeWaiting),
  /** The PRs it depends on, in the order they were declared; absent when none was. */
  dependsOn: Schema.optionalKey(
    Schema.Array(PrDependency).check(Schema.isMaxLength(MAX_PR_DEPENDENCIES)),
  ),
});
export type BoundPr = typeof BoundPr.Type;

/** The dependencies `merge_when_ready` waits on: those it wasn't told it needn't. */
export const mergeAfterDependencies = (bound: BoundPr): ReadonlyArray<PrDependency> =>
  (bound.dependsOn ?? []).filter((dependency) => dependency.mergeAfter !== false);

/** The most workflow runs a thread watches at once; each one is a lookup every poll. */
export const MAX_RUN_WATCHES = 8;

/** A GitHub Actions run a thread waits on (`run_monitor`): one message into it when the run completes. */
export { RunWatch } from "./run-watch.ts";

/** The most PRs a thread follows beside `boundPr`; each one is a lookup in every GitHub sweep. */
export const MAX_EXTRA_PRS = 8;

/** Whether two bindings name the same PR; GitHub treats `owner/repo` case-insensitively. */
export const samePr = (
  a: Pick<BoundPr, "repo" | "number">,
  b: Pick<BoundPr, "repo" | "number">,
): boolean => a.number === b.number && a.repo.toLowerCase() === b.repo.toLowerCase();

/**
 * A PR the user took out of the thread's PR strip. It stays bound or followed; only its row goes, and
 * it comes back by itself when something new needs the user (the web app's `prAttentionOf`).
 */
export const HiddenPr = Schema.Struct({
  /** `owner/repo`. */
  repo: Schema.String,
  number: Schema.Int,
  /** The PR's state when it was hidden; an open PR hidden while closed or merged was reopened. */
  state: Schema.optionalKey(PrState),
  /** What already needed the user when it was hidden, which doesn't bring the row back. */
  seen: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(8))),
});
export type HiddenPr = typeof HiddenPr.Type;

/** The most hidden PRs a thread keeps; hiding one more forgets the oldest. */
export const MAX_HIDDEN_PRS = 16;

/** The most docs a thread keeps off its composer; hiding one more forgets the oldest. */
export const MAX_HIDDEN_DOCS = 32;

export const CompletedReason = Schema.Literals(["agent", "user", "prMerged"]);
export type CompletedReason = typeof CompletedReason.Type;

/** A PR by its badge's number and URL, which also names its repo. */
export const PrMark = Schema.Struct({ number: Schema.Int, url: Schema.String });
export type PrMark = typeof PrMark.Type;

/** Whether two marks name the same PR; GitHub treats URLs case-insensitively. */
export const samePrMark = (a: PrMark, b: PrMark): boolean =>
  a.number === b.number && a.url.toLowerCase() === b.url.toLowerCase();

/** The most merges a thread remembers having settled on; past it the oldest are forgotten. */
export const MAX_SETTLED_MERGES = 32;

/**
 * What a thread looked like when it was last seen completed with a merge in: kept after work resumes
 * and clears the completion, so the same merges never complete it again. `head` and `changesToken`
 * are the checkout's then, what work since is measured from.
 */
export const MergeSettle = Schema.Struct({
  /**
   * Every merge the thread has settled on or seen while completed, oldest first, rebinds included;
   * a merge not among them completes the thread again.
   */
  merged: Schema.Array(PrMark).check(Schema.isMaxLength(MAX_SETTLED_MERGES)),
  head: Schema.optionalKey(Schema.String),
  changesToken: Schema.optionalKey(Schema.String),
});
export type MergeSettle = typeof MergeSettle.Type;

/** Persisted explicit workspace switch; the prior owner is never inferred from the requested model. */
export const SessionSwitch = Schema.Struct({
  id: Schema.String,
  previous: ModelRef,
  target: ModelRef,
  mode: PermissionMode,
  phase: Schema.Literals(["checkpoint", "retry", "stopping", "starting", "ready", "failed"]),
  oldExited: Schema.Boolean,
  /** Release proof for this exact id; a closed pre-spawn path is distinct from actual EXIT. */
  targetRelease: Schema.optionalKey(Schema.Literals(["notStarted", "exited"])),
  /** Admission proof belongs to the previous failed attempt, never to this new target. */
  retryFrom: Schema.optionalKey(
    Schema.Struct({ id: Schema.String, release: Schema.Literals(["notStarted", "exited"]) }),
  ),
  checkpointTurnId: Schema.optionalKey(TurnId),
  detail: Schema.optionalKey(Schema.String),
  /**
   * Any thread's switch: how its handoff note is written (`Handoff.noteMode`), and the old
   * session's note once its last turn wrote it. The orchestrator's writes its note in its
   * checkpoint turn, and its boot digest carries it (`OutboxState.switchBoot`).
   */
  handoff: Schema.optionalKey(
    Schema.Struct({
      note: SwitchNoteMode,
      text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(HANDOFF_NOTE_MAX_CHARS))),
      /**
       * Limit mode's: why the old agent couldn't write the note, by its own report. `detail` is
       * the provider's error, untrusted, which only ever goes inside the handoff's fence.
       */
      limit: Schema.optionalKey(
        Schema.Struct({
          reason: Schema.Literals(["usage", "failed"]),
          until: Schema.optionalKey(Schema.Number),
          detail: Schema.optionalKey(
            Schema.String.check(Schema.isMaxLength(THREAD_ERROR_TEXT_MAX)),
          ),
        }),
      ),
      /**
       * The turn that carried the handoff to the new session, once the agent took it. Absent at
       * `ready`, a restart still owes the new session its handoff before anything else goes.
       */
      delivered: Schema.optionalKey(TurnId),
      /**
       * The attempt (`Handoff.switchId`) the divider is written under: the first one. A reopen
       * of the target takes a fresh attempt id, as a startup id is never used twice.
       */
      divider: Schema.optionalKey(Schema.String),
    }),
  ),
  /**
   * The session the thread had, kept until the target is confirmed. Present, a switch that fails
   * with no target process (none started, or its exit proved) and the old one's exit proved goes
   * back to it rather than staying `failed`. Set by any thread's switch; the orchestrator's has none.
   */
  source: Schema.optionalKey(
    Schema.Struct({
      agentSessionId: Schema.optionalKey(Schema.String),
      agentSessionUnused: Schema.optionalKey(Schema.Boolean),
      codexHome: Schema.optionalKey(CodexHome),
      forkedFrom: Schema.optionalKey(
        Schema.Struct({
          threadId: Schema.optionalKey(ThreadId),
          agentSessionId: Schema.optionalKey(Schema.String),
          codexHome: Schema.optionalKey(CodexHome),
        }),
      ),
    }),
  ),
});
export type SessionSwitch = typeof SessionSwitch.Type;

/**
 * How much a thread started from a profile does outwardly without asking: the levels a workspace's
 * autonomy has (`Autonomy` in `workspaces.ts`, which a test holds this to).
 */
export const ProfileAutonomy = Schema.Literals(["supervised", "publish", "full"]);
export type ProfileAutonomy = typeof ProfileAutonomy.Type;

/**
 * How a thread started from a profile answers the person: `sent` gives it `message_user`, tells it
 * that only what it sends with that reaches them, and reminds it once when a turn ends without
 * (`sent-replies.ts`). For a host whose transcript shows only what was sent. An orchestrator without
 * a profile always answers so (`sendsReplies`).
 */
export const ProfileReplies = Schema.Literals(["sent"]);
export type ProfileReplies = typeof ProfileReplies.Type;

/** The most a profile's charter holds, in characters. */
export const PROFILE_CHARTER_MAX = 64_000;

/**
 * The one MCP server a thread started from a profile is given beside Gram's own, by address.
 * Never a credential: whoever runs the session authenticates it to the server some other way.
 */
export const ProfileConnectorServer = Schema.Struct({
  /** A server name both agents take; never Gram's own (`profileProblems`). */
  name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
  /** An http or https address with no user, query or fragment (`connectorEntryProblem`). */
  url: Schema.String.check(Schema.isMaxLength(300)),
});
export type ProfileConnectorServer = typeof ProfileConnectorServer.Type;

/**
 * `none`: the thread's sessions have no way to run a program. Its agent keeps the tools that read,
 * write and search files in the thread's own folder, its skills, the model's own web search and its
 * MCP servers, and gets no shell and no web fetch. Claude Code may start helper agents, held to the
 * same tools in the same folder; Grok Build may not, since its helpers bring tools of their own
 * (`docs/THREAD_PROFILES.md#no-commands`).
 */
export const ProfileCommands = Schema.Literal("none");
export type ProfileCommands = typeof ProfileCommands.Type;

const WITHOUT_COMMANDS: ReadonlyArray<AgentKind> = ["claude", "grok"];

/** Whether `agent`'s sessions can be held to no commands (`ProfileCommands`). */
export const runsWithoutCommands = (agent: AgentKind): boolean => WITHOUT_COMMANDS.includes(agent);

/** Whether `thread` runs no commands and so can't have a session of `agent`'s. */
export const commandsNeeded = (
  thread: { readonly profile?: { readonly commands?: ProfileCommands } },
  agent: AgentKind,
): boolean => thread.profile?.commands === "none" && !runsWithoutCommands(agent);

/** Why a thread whose profile gives it no commands can't run on `agent`; read with `commandsNeeded`. */
export const COMMANDS_NEEDED =
  "This thread may run no commands, and only Claude Code and Grok Build can be held to that. Nothing was changed.";

/**
 * What a thread started from a profile (`thread.createFromProfile`) keeps of it: what every
 * session it opens is given again, and who supplied it. The files the profile laid into the
 * thread's folder are there and not here.
 */
export const ThreadProfileBinding = Schema.Struct({
  /** The profile's own name, as its supplier calls it. */
  name: Schema.optionalKey(Schema.String),
  /**
   * What the profile was made from, in its supplier's words: opaque here, kept so the supplier can
   * tell which of its records a thread came from.
   */
  source: Schema.optionalKey(
    Schema.Struct({ id: Schema.String, version: Schema.optionalKey(Schema.String) }),
  ),
  /** Standing instructions, added to the agent's system prompt at every session open. */
  charter: Schema.String.check(Schema.isMaxLength(PROFILE_CHARTER_MAX)),
  /** Absent is `publish`; read it through `profileAutonomyOf`. */
  autonomy: Schema.optionalKey(ProfileAutonomy),
  /**
   * The thread's one MCP server beside Gram's own. Absent, its sessions get no other server at
   * all, whatever the agent on that machine is configured with.
   */
  server: Schema.optionalKey(ProfileConnectorServer),
  /**
   * The models the profile names to fall back to, in order, each on its `agent` (absent: the
   * thread's own). A thread whose provider goes down or runs out of usage moves to the next of them
   * by itself (`LimitWait.backup`), never after a safety refusal, a spend cap or a lost sign-in.
   */
  fallbacks: Schema.optionalKey(Schema.Array(ProfileFallback)),
  /**
   * The only models the thread's sessions may run, lower-cased: the profile's model, fallbacks and
   * choices, where it named choices (`ProfileModel.choices`). Absent: any model.
   */
  models: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Absent: whatever it writes is its answer. */
  replies: Schema.optionalKey(ProfileReplies),
  /** Nobody follows it: a card left unanswered is declined in time. Absent: it waits for a person. */
  unattended: Schema.optionalKey(Schema.Literal(true)),
  /** Its sessions run no commands (`ThreadProfile.commands`). Absent: they may. */
  commands: Schema.optionalKey(ProfileCommands),
  /** It is kept from the shared folder (`ThreadProfile.sharedFolder`). Absent: it has it. */
  sharedFolder: Schema.optionalKey(Schema.Literal("none")),
});
export type ThreadProfileBinding = typeof ThreadProfileBinding.Type;

const plainModelId = (id: string): string =>
  id
    .trim()
    .toLowerCase()
    .replace(/\[1m\]$/, "")
    .replace(/-\d{8}$/, "");

/**
 * Whether a thread's profile lets its sessions run a model: named by `id`, or by `runs`, the pinned
 * id a catalogue row runs. Every model where the profile sets no limit.
 */
export const profileAllowsModel = (
  binding: Pick<ThreadProfileBinding, "models"> | undefined,
  id: string,
  runs?: string,
): boolean => {
  const models = binding?.models;
  if (models === undefined) return true;
  const allowed = new Set(models.map(plainModelId));
  return allowed.has(plainModelId(id)) || (runs !== undefined && allowed.has(plainModelId(runs)));
};

/** Why a thread's profile refuses `model`, naming the models it allows; read with `profileAllowsModel`. */
export const profileModelRefusal = (
  binding: Pick<ThreadProfileBinding, "models">,
  model: string,
): string => {
  const models = binding.models ?? [];
  return models.length === 0
    ? `This thread's profile allows no model, so ${model} can't run here.`
    : `This thread's profile doesn't allow ${model}. It runs only ${models.join(", ")}. Nothing was changed.`;
};

/** The level a thread's profile works at: `publish` when it names none. */
export const profileAutonomyOf = (
  binding: Pick<ThreadProfileBinding, "autonomy">,
): ProfileAutonomy => binding.autonomy ?? "publish";

/**
 * A thread started before its machine (`POST /threads/from-profile` with `machine: "later"`): it
 * is stored, what is sent to it waits in its queue, and no session opens until a machine is named
 * for it (`POST /threads/move-to-machine`), which makes its folder there and sends the queue.
 */
export const AwaitingMachine = Schema.Struct({
  /** Epoch ms the wait began: the start, or the last time it was begun again after a failure. */
  since: Schema.Number,
  /**
   * The person the thread was started by, where the start named one. Until the thread is placed
   * only they reach it, and it is placed only on a machine started for them or for nobody.
   */
  startedBy: Schema.optionalKey(Schema.String),
  /**
   * No machine came: when that was established and why, in a sentence for the person. The queue is
   * kept, and naming a machine later still places the thread and sends it.
   */
  failed: Schema.optionalKey(Schema.Struct({ at: Schema.Number, message: Schema.String })),
});
export type AwaitingMachine = typeof AwaitingMachine.Type;

/** Where a thread sent from here runs (`Thread.sentTo`), and how it stood when last heard from. */
export const SentTo = Schema.Struct({
  origin: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
  /** What the server calls itself. */
  server: Schema.String.check(Schema.isMaxLength(200)),
  workspaceId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  /** The workspace's name there. */
  workspace: Schema.String.check(Schema.isMaxLength(200)),
  /** The thread's id there. */
  threadId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  branch: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  /** Epoch ms it was sent. */
  at: Schema.Number,
  /** How it stood when last heard from: the server's word. */
  state: Schema.Literals(["running", "waiting", "done", "failed", "stopped"]),
  working: Schema.optionalKey(Schema.Boolean),
  /** The newest message there this record has followed: the next wait starts after it. */
  latest: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  /** Its last reply there, as last heard. */
  reply: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_000))),
  /** Epoch ms it was last heard from. */
  heardAt: Schema.optionalKey(Schema.Number),
  /** Why it isn't heard from now, in a sentence: signed out there, say. */
  unheard: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  /** Epoch ms its orchestrator messaged it, kept until it answers: an end read before then is not its last. */
  askedAt: Schema.optionalKey(Schema.Number),
});
export type SentTo = typeof SentTo.Type;

/** A server signed in to that a thread moved to, and the workspace there it is in. */
export const MovedToServer = Schema.Struct({
  origin: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
  workspaceId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});
export type MovedToServer = typeof MovedToServer.Type;

export const Thread = Schema.Struct({
  id: ThreadId,
  /**
   * Stamped from the store's `feed_revision` counter by every write of the thread, so a later write
   * always has a higher one. Publishes can land out of commit order; a client drops an upsert older
   * than the thread it holds. Absent on a thread no write has stamped yet.
   */
  revision: Schema.optionalKey(Schema.Number),
  projectId: ProjectId,
  title: Schema.String,
  /** The user renamed it; helper-LLM titles must not overwrite. */
  userNamed: Schema.Boolean,
  /**
   * The agent named it (`set_title`), so helper-LLM titles must not overwrite that either. Recorded
   * rather than read off the text: the agent can pick the very words the helper did, and a second
   * helper title would then replace the agent's.
   */
  agentNamed: Schema.optionalKey(Schema.Boolean),
  model: ModelRef,
  speedState: Schema.optionalKey(SpeedState),
  sessionSwitch: Schema.optionalKey(SessionSwitch),
  mode: PermissionMode,
  checkout: Checkout,
  /**
   * Another worktree of the same repo the agent moved into mid-session, followed while
   * `agents.followWorktreeMoves` is on. Panels and git state use it; resume still uses `checkout`.
   */
  currentCheckout: Schema.optionalKey(Checkout),
  /** The agent's own session id (Claude transcript id), used for resume. */
  agentSessionId: Schema.optionalKey(Schema.String),
  /**
   * The session has an id but has never received a message, so there is no transcript to resume:
   * it opens fresh under the same id (a fork re-forks its source). Absent once a message was sent.
   */
  agentSessionUnused: Schema.optionalKey(Schema.Boolean),
  /**
   * The agent message the thread was last rewound to. While that is still the last the thread heard,
   * its session is resumed there, since the session's own file also holds the turns taken away.
   */
  rewoundTo: Schema.optionalKey(Schema.String),
  /**
   * Codex: the `CODEX_HOME` the agent session lives in, recorded when it first opens. Absent for
   * other agents, and for a session resumed by id without one, which lives in the user's own.
   */
  codexHome: Schema.optionalKey(CodexHome),
  /** How the last failed turn failed; cleared when a later turn completes. */
  lastError: Schema.optionalKey(ThreadError),
  /**
   * The joined machine it runs on went away under it (`MachineIncident`): apart from `lastError`,
   * which a later failure replaces; cleared by a turn that completes, or a resume after it.
   */
  machineIncident: Schema.optionalKey(MachineIncident),
  /**
   * Its joined machine is being replaced and its session waits to carry on there (`MachineMove`):
   * shown as a notice, not a failure. Cleared when the session ends.
   */
  machineMove: Schema.optionalKey(MachineMove),
  ...ThreadMoveFields,
  /**
   * The last save of its work on a joined machine that reached the remote (`wip-keeper.ts`): when,
   * and the files it held. What a lost machine gives back.
   */
  savedWork: Schema.optionalKey(SavedWork),
  /** Waiting out a provider limit, to resume on its own; cleared when it resumes or is cancelled. */
  limitWait: Schema.optionalKey(LimitWait),
  /**
   * The last limit wait ended early, as fresh data showed the limit no longer applied; cleared
   * when another wait begins or the user sends their own input.
   */
  limitCleared: Schema.optionalKey(LimitCleared),
  labels: ThreadLabels,
  pinned: Schema.Boolean,
  parked: Schema.Boolean,
  /**
   * Epoch ms it was last archived (`parked` set), stamped by the store's update and dropped when
   * it is unarchived. Absent for a thread archived before this was recorded, or created archived.
   */
  parkedAt: Schema.optionalKey(Schema.Number),
  /** Older persisted forks may only identify the source conversation, not its Gram thread. */
  forkedFrom: Schema.optionalKey(ForkedFrom),
  /**
   * Branched off `forkedFrom` at one of its messages: which was the last kept (absent when none
   * was), whether the agent's session went on or a new one was told the turns, and whether the
   * files are those of that point or the source's latest.
   */
  branchedAt: Schema.optionalKey(BranchedAt),
  /**
   * Moved here from another Gram with its conversation (`thread.transfer.import`). Until `seeded`,
   * its first session here opens fresh and reads the recent turns, since no agent session moves.
   */
  transferredFrom: Schema.optionalKey(
    Schema.Struct({
      /** The other Gram's name for itself, as the person knows it. */
      name: Schema.String.check(Schema.isMaxLength(200)),
      /** Epoch ms it arrived. */
      at: Schema.Number,
      /** The bundle's `exportedAt`: which export of it this is. */
      exportedAt: Schema.optionalKey(Schema.Number),
      /** The person the platform in front brought it in for, by the id it states for them. */
      by: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
      seeded: Schema.optionalKey(Schema.Boolean),
      /**
       * Brought back from this server and workspace, whose copy there is not yet read-only: until
       * it is (`/threads/settled-there`), the thread is open in two places.
       */
      leftOpen: Schema.optionalKey(MovedToServer),
    }),
  ),
  /**
   * Moved from here to another Gram (`thread.transfer.settle`): this record is a read-only copy,
   * archived, and the thread carries on there.
   */
  transferredTo: Schema.optionalKey(
    Schema.Struct({
      name: Schema.String.check(Schema.isMaxLength(200)),
      /** Epoch ms it left. */
      at: Schema.Number,
      /** Where to open it there, when the other Gram said. */
      url: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
      /**
       * The server signed in to that has it, and the workspace there, when it went to one: where
       * bringing it back asks for it.
       */
      server: Schema.optionalKey(MovedToServer),
      /**
       * The person the platform in front took it away for, by the id it states for them: only
       * they bring it back here.
       */
      by: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    }),
  ),
  /**
   * Sent to run on a server signed in to, as a thread of a workspace there (`send_worker`): this
   * record follows it from here and runs nothing. No session opens for it; what it says is read
   * from the server, and a message or a stop goes there.
   */
  sentTo: Schema.optionalKey(SentTo),
  /** Raised by the user or the `set_unread` app tool; cleared when the thread is viewed. */
  unread: Schema.Boolean,
  /**
   * Epoch ms the user snoozed it until (`thread.snooze`). While set it is out of the active lists;
   * the server's wakes clear it at that time, or sooner when the thread asks something or fails,
   * and raise `unread` then. Absent while not snoozed.
   */
  snoozedUntil: Schema.optionalKey(Schema.Number),
  /** Epoch ms the work was marked done and ready for review. */
  completedAt: Schema.optionalKey(Schema.Number),
  /** Who or what marked it completed; present only while `completedAt` is set. */
  completedReason: Schema.optionalKey(CompletedReason),
  /** Present once a merge has completed the thread; it outlives that completion. */
  settledMerge: Schema.optionalKey(MergeSettle),
  boundPr: Schema.optionalKey(BoundPr),
  /**
   * Further PRs the thread follows beside `boundPr`, in the order they were bound. Each has its own
   * CI and review monitors and merge intent (the PR tools' `pr`); the PR panel, babysit mode and
   * `depends_on` stay with `boundPr`, and merging one never completes the thread. Capped in the
   * schema too, so a stored or imported thread can't widen every GitHub sweep past `MAX_EXTRA_PRS`.
   */
  extraPrs: Schema.optionalKey(Schema.Array(BoundPr).check(Schema.isMaxLength(MAX_EXTRA_PRS))),
  jobs: Schema.optionalKey(Schema.Array(WorkerJob)),
  /** The number the thread works towards (`set_number_goal`); the last one stays once it ended. */
  numberGoal: Schema.optionalKey(NumberGoal),
  lockWaits: Schema.optionalKey(Schema.Array(LockWait)),
  /** Workflow runs the thread waits on, oldest first; each goes once its run completes. */
  runWatches: Schema.optionalKey(Schema.Array(RunWatch).check(Schema.isMaxLength(MAX_RUN_WATCHES))),
  /** PRs kept out of the PR strip (`pr.hide`), oldest first; bindings are untouched. */
  hiddenPrs: Schema.optionalKey(Schema.Array(HiddenPr).check(Schema.isMaxLength(MAX_HIDDEN_PRS))),
  /**
   * Docs whose chip the user put away above this thread's composer (`thread.hideDoc`), oldest
   * first. Kept by doc id alone, so a later save of the doc leaves it hidden; the doc itself and
   * its cards are untouched.
   */
  hiddenDocs: Schema.optionalKey(Schema.Array(DocId).check(Schema.isMaxLength(MAX_HIDDEN_DOCS))),
  /** Babysit mode on the bound PR (`thread.setBabysit`); absent while off. */
  babysit: Schema.optionalKey(BabysitState),
  /**
   * The PR head `pr_request_rereview` last posted its command on without a card. On the thread, not
   * in `babysit`, because `auto` mode waives that card with no babysit state to keep it in.
   */
  rereviewRequestedOn: Schema.optionalKey(Schema.String),
  /** Folders beyond the checkout that the user granted the agent (`request_directory`). */
  additionalDirectories: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * The thread was given the user's browser: by its orchestrator at spawn (`spawn_worker`'s
   * `browser`, where `workspaces.workerBrowser` allows) or by the user (`thread.setBrowser`). Its
   * sessions get it only while its agent's consent allows (`browserUseAllowed`), and a Codex one
   * only in the user's own `CODEX_HOME`. An orchestrator's follows `orchestratorBrowserOn` instead.
   */
  browser: Schema.optionalKey(Schema.Boolean),
  /**
   * Worktrees in other repos that a worker was given for a change spanning them, on its feature's
   * branch. The thread's git state, checkpoints and diff follow `checkout` alone; these are held so
   * no other thread is opened on them and so closing the worker can release them.
   */
  extraCheckouts: Schema.optionalKey(Schema.Array(Checkout)),
  /** The latest hook outcome for each worktree and phase. */
  worktreeHooks: Schema.optionalKey(Schema.Array(ThreadWorktreeHook)),
  /**
   * Branches observed in held worker worktrees, scoped by machine and path; checkout moves grant no
   * ownership. One recorded before `hostId` was can't say which machine it was seen on.
   */
  ownedBranches: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        branch: Schema.String,
        hostId: Schema.optionalKey(HostId),
      }),
    ),
  ),
  /** What the thread is for the server beyond a plain conversation; absent for a plain thread. */
  role: Schema.optionalKey(ThreadRole),
  /**
   * The profile the thread was started from (`thread.createFromProfile`), which its sessions open
   * by; absent for every other thread. Set when the thread is made and never changed after.
   */
  profile: Schema.optionalKey(ThreadProfileBinding),
  /**
   * Set while the thread waits for a machine to be named for it (`AwaitingMachine`): it was started
   * from a profile before its machine was there. Absent on every other thread, and once it is
   * placed. A client that doesn't read it still shows the thread, as one whose machine is away.
   */
  awaitingMachine: Schema.optionalKey(AwaitingMachine),
  /**
   * A memory update's on a server that runs no work itself (a headless control plane): the
   * joined machine its session runs on, while its folder stays this server's and its files are
   * reached through its app tools alone. Set when the dream is made and never changed after;
   * absent on every other thread, and on a dream that runs here (`sessionHostOf`).
   */
  dreamHost: Schema.optionalKey(HostId),
  /**
   * A session of this thread never has its machine started: one that is off, or being stopped,
   * refuses the session at once. A memory update nobody asked for has it, from its first row, so it
   * holds after a restart of the server too.
   */
  startsNoMachine: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The one person who may see the thread, by the subject fronted sign-in names them with: set by
   * an embedding host when it starts the thread from a profile (`ProfileStartRequest.readableBy`)
   * and never changed or cleared after. Every thread it spawns has the same. Nobody else, and no
   * caller without a signed-in person, sees anything of it: not in a list, a search, an event, a
   * read or another thread's tools. Absent: the thread is everyone's to see, as ever.
   */
  readableBy: Schema.optionalKey(Schema.String),
  /**
   * Who else may read a thread readable by one person (`readableBy`), by the subjects fronted
   * sign-in names them with: they see it as its person does, in a list, a search, an event, a
   * transcript, its outputs and files, but never act on it (no send, answer, stop, setting or
   * terminal). Their agents read nothing of it either. Set by an embedding host
   * (`ProfileStartRequest.readers`, `THREAD_READERS_PATH`), copied to every thread it spawns or
   * forks, and changed only by that host. Absent or empty: its person alone. Ignored on a thread
   * without `readableBy`, which is everyone's.
   */
  readers: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * The person the thread works for, by the subject fronted sign-in names them with: who started
   * it, or for a thread another thread spawned, its spawner's person (a worker its orchestrator's).
   * Set when the thread is made and never changed after. Absent without a signed-in person: a
   * thread of the desktop app, or one an agent started for nobody.
   */
  startedBy: Schema.optionalKey(Schema.String),
  /**
   * The conversations of an embedding host this thread owns now (`ConversationRef`): the ones its
   * `reply` may answer. A thread owns one when the host first sends it a message there, or when its
   * orchestrator hands it over (`spawn_worker`'s `conversations`); a worker's go back to its
   * orchestrator when it closes. Absent: none.
   */
  conversations: Schema.optionalKey(Schema.Array(OwnedConversation)),
  /**
   * The workspace the thread belongs to: the one an orchestrator runs, or the one a worker was
   * spawned in or joined (`thread.joinWorkspace`, `adopt_thread`). A worker keeps it when its
   * orchestrator goes, so the next orchestrator there can see it; `thread.detach` clears it.
   */
  workspaceId: Schema.optionalKey(WorkspaceId),
  /**
   * The orchestrator that spawned this worker, or took it on when it joined; cleared by
   * `thread.detach` or when it goes.
   */
  spawnedBy: Schema.optionalKey(SpawnedBy),
  /** Position in the manually ordered sidebar; set by `threads.reorder`, absent until placed. */
  sortOrder: Schema.optionalKey(Schema.Number),
  /** Epoch ms. */
  createdAt: Schema.Number,
  /** Epoch ms. */
  lastActivityAt: Schema.Number,
  /**
   * Epoch ms the user last moved away from the thread, having had it in the focused pane of a
   * focused window. Absent until they first have; `recapDue` reads it.
   */
  lastViewedAt: Schema.optionalKey(Schema.Number),
});
export type Thread = typeof Thread.Type;

/**
 * Whether the thread's agent, not the user, answers for its PR's events (CI settling, a merge, a
 * watched run, a review round, babysitting stopping): a worker, which an orchestrator spawned. Those
 * events wake the worker to act on them and never notify the user; the user hears from the worker
 * or its orchestrator when they're needed. A solo thread's PR events are the user's.
 */
export const agentOwnsPrEvents = (thread: Pick<Thread, "spawnedBy">): boolean =>
  thread.spawnedBy !== undefined;

/**
 * Whether a thread's sessions get the user's browser, as the server opens them
 * (`thread.browserStatus`): `off` when it wasn't lent it, `on`, `held` when a consent in Settings
 * holds it back (`why`), and `unavailable` when this thread's session can't have it at all (`why`):
 * a Codex thread in Gram's own Codex home, one on a gateway, one started from a profile.
 */
export const ThreadBrowserStatus = Schema.Struct({
  state: Schema.Literals(["off", "on", "held", "unavailable"]),
  why: Schema.optionalKey(Schema.String),
  /** Why lending it would do nothing for this thread, lent or not; absent where it could. */
  cannot: Schema.optionalKey(Schema.String),
  /**
   * With `on`: what the thread's running session, opened with the browser, still lacks to use it,
   * as its own MCP servers report (the extension isn't connected, the plugins aren't installed).
   * Absent when it has it, and when no such session runs to ask.
   */
  notReady: Schema.optionalKey(Schema.String),
});
export type ThreadBrowserStatus = typeof ThreadBrowserStatus.Type;

/** The furthest ahead `thread.snooze` takes, in calendar days. */
export const SNOOZE_AHEAD_MAX_DAYS = 90;

/** Whether the user snoozed the thread and it hasn't come back yet. */
export const isSnoozed = (thread: Pick<Thread, "snoozedUntil">): boolean =>
  thread.snoozedUntil !== undefined;

/**
 * Why a PR tool or action refuses an orchestrator's own thread. It drives many PRs through its
 * workers, and the one its checkout's branch has is none of them.
 */
export const ORCHESTRATOR_HAS_NO_PR =
  "An orchestrator follows no pull request of its own: each of its workers carries its own. Read one with pr_status and the worker's threadId.";

/**
 * Whether `thread` claims `pr` as its own to merge: its main PR, or one it follows beside it with a
 * merge armed (`mergeWhenReady`).
 */
export const claimsPr = (
  thread: Pick<Thread, "boundPr" | "extraPrs">,
  pr: Pick<BoundPr, "repo" | "number">,
): boolean =>
  (thread.boundPr !== undefined && samePr(thread.boundPr, pr)) ||
  (thread.extraPrs ?? []).some((extra) => extra.mergeWhenReady !== undefined && samePr(extra, pr));

/**
 * The thread besides `threadId`, not archived, that follows `pr` beside its own main PR with a
 * merge armed: a main binding of `pr` elsewhere would claim it from that thread.
 */
export const armedFollowerOf = (
  threads: ReadonlyArray<Thread>,
  threadId: string,
  pr: Pick<BoundPr, "repo" | "number">,
): Thread | undefined =>
  threads.find(
    (other) =>
      other.id !== threadId &&
      !other.parked &&
      !(other.boundPr !== undefined && samePr(other.boundPr, pr)) &&
      claimsPr(other, pr),
  );

/**
 * `thread` with each PR it follows listed once: an extra that is also `boundPr` goes, and so does a
 * repeated extra. Every write of a thread passes through this, so no writer of `boundPr` (bind,
 * promote, babysit, the review monitor, PR create and checkout) can leave one PR with two rows, and
 * none can leave an orchestrator following a PR, watching one or babysitting one.
 */
export const normalizeThreadPrs = (thread: Thread): Thread => {
  if (thread.role === "orchestrator") {
    const { boundPr, extraPrs, babysit, rereviewRequestedOn, ...rest } = thread;
    const held = [boundPr, extraPrs, babysit, rereviewRequestedOn].some((v) => v !== undefined);
    return held ? rest : thread;
  }
  const extras = thread.extraPrs;
  if (extras === undefined) return thread;
  const kept = extras.filter(
    (extra, index) =>
      !(thread.boundPr !== undefined && samePr(thread.boundPr, extra)) &&
      extras.findIndex((other) => samePr(other, extra)) === index,
  );
  if (kept.length === extras.length) return thread;
  const { extraPrs, ...rest } = thread;
  void extraPrs;
  return kept.length === 0 ? rest : { ...rest, extraPrs: kept };
};

export const Attachment = Schema.Struct({
  path: Schema.String,
  name: Schema.optionalKey(Schema.String),
  mediaType: Schema.optionalKey(Schema.String),
});
export type Attachment = typeof Attachment.Type;

/**
 * Gram asking an idle thread's agent to compact (`/compact`) before its prompt cache expires: the
 * transcript shows this rather than a message from the user.
 */
export const IdleCompactNotice = Schema.Struct({
  kind: Schema.Literal("idleCompact"),
  /** The context it starts from, in tokens. */
  contextTokens: Schema.Int,
  /** The workspace whose setting asked for it, so the transcript can link to that setting. */
  workspaceId: Schema.optionalKey(WorkspaceId),
});
export type IdleCompactNotice = typeof IdleCompactNotice.Type;

export const UserInput = Schema.Struct({
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
  /** A structured notice the transcript renders as a card; the agent reads `text`. */
  notice: Schema.optionalKey(
    Schema.Union([ReviewNotice, HumanReviewNotice, OrchestrationDigest, IdleCompactNotice]),
  ),
  /** Set when another thread sent the message (`send_message`); the transcript names the sender. */
  origin: Schema.optionalKey(MessageOrigin),
  /**
   * The note on Waiting on you the server added at the end of `text` as it sent the message
   * (`waitNoteText`), which the transcript shows as a line of its own. Never set by a client.
   */
  waitNote: Schema.optionalKey(Schema.String),
  /**
   * The embedding host's conversation the message came from (`/embed/v1/thread-messages`): the
   * transcript says where it came from, and the agent is told so it can answer there.
   */
  conversation: Schema.optionalKey(ConversationRef),
  /**
   * The name of the person an embedding host wrote it for (`/embed/v1/thread-messages`'
   * `person.name`), which the agent reads above it. Several people may write as one subject there,
   * so the name is how the agent tells them apart. Never set by a client.
   */
  writtenBy: Schema.optionalKey(Schema.String),
  /**
   * Who wrote it, as the server establishes: `user` for what the user typed into a Gram surface,
   * `server` for a notice Gram wrote. Absent for another thread's message (`origin`) and for a
   * notice queued by its key alone, which is Gram's. Only `user` is ever taken as the user's own words.
   */
  author: Schema.optionalKey(InputAuthor),
  ...WordsFields,
  /**
   * What the person was in on their own screen as they sent it from the companion, read when they
   * sent it: the agent reads it as one line above the text, the transcript as a note under it.
   */
  screen: Schema.optionalKey(ScreenContext),
});
export type UserInput = typeof UserInput.Type;

export const PermissionBehavior = Schema.Literals(["allow", "deny", "ask"]);
export type PermissionBehavior = typeof PermissionBehavior.Type;

export const PermissionUpdateDestination = Schema.Literals([
  "userSettings",
  "projectSettings",
  "localSettings",
  "session",
  "cliArg",
]);
export type PermissionUpdateDestination = typeof PermissionUpdateDestination.Type;

export const PermissionRuleValue = Schema.Struct({
  toolName: Schema.String,
  ruleContent: Schema.optionalKey(Schema.String),
});
export type PermissionRuleValue = typeof PermissionRuleValue.Type;

const rulesUpdate = <const T extends "addRules" | "replaceRules" | "removeRules">(type: T) =>
  Schema.Struct({
    type: Schema.Literal(type),
    rules: Schema.Array(PermissionRuleValue),
    behavior: PermissionBehavior,
    destination: PermissionUpdateDestination,
  });

const directoriesUpdate = <const T extends "addDirectories" | "removeDirectories">(type: T) =>
  Schema.Struct({
    type: Schema.Literal(type),
    directories: Schema.Array(Schema.String),
    destination: PermissionUpdateDestination,
  });

export const PermissionUpdate = Schema.Union([
  rulesUpdate("addRules"),
  rulesUpdate("replaceRules"),
  rulesUpdate("removeRules"),
  Schema.Struct({
    type: Schema.Literal("setMode"),
    mode: PermissionMode,
    destination: PermissionUpdateDestination,
  }),
  directoriesUpdate("addDirectories"),
  directoriesUpdate("removeDirectories"),
]);
export type PermissionUpdate = typeof PermissionUpdate.Type;

export const ApprovalScope = Schema.Literals(["once", "session", "always"]);
export type ApprovalScope = typeof ApprovalScope.Type;

export const ApprovalRequest = Schema.Struct({
  kind: Schema.Literal("approval"),
  ...RequestFields,
  toolName: Schema.String,
  /** The SDK has no `title`; the card is built from `displayName` + `input`. */
  displayName: Schema.String,
  /**
   * The card's question, for a Gram tool that words its own ("Send worker to Example?"); absent,
   * the card asks "Allow <displayName>?".
   */
  title: Schema.optionalKey(Schema.String),
  input: Schema.Record(Schema.String, Schema.Unknown),
  /** The model's own description of the call. */
  description: Schema.optionalKey(Schema.String),
  decisionReason: Schema.optionalKey(Schema.String),
  /**
   * What the program that runs the agent, or Gram, warns of about this call ("Runs outside the
   * sandbox."): never the model's words, and shown on every card before the answer.
   */
  warnings: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * Why an app tool call the workspace's `full` autonomy would otherwise cover still asks, in a few
   * words for the orchestrator's ledger; `decisionReason` says it to the user.
   */
  autonomyNote: Schema.optionalKey(Schema.String),
  blockedPath: Schema.optionalKey(Schema.String),
  suggestions: Schema.Array(PermissionUpdate),
  /** Scopes the card may offer; absent means all. Outward app tools send `["once"]`. */
  scopes: Schema.optionalKey(Schema.Array(ApprovalScope)),
  /**
   * The public host an agent asks to browse in the Preview pane: the card offers "Always for this
   * host", whose `always` answer adds it to Settings → Agent may browse.
   */
  browseHost: Schema.optionalKey(Schema.String),
  ...AllowElsewhereFields,
});
export type ApprovalRequest = typeof ApprovalRequest.Type;

export const QuestionOption = Schema.Struct({
  label: Schema.String,
  description: Schema.String,
  preview: Schema.optionalKey(Schema.String),
});
export type QuestionOption = typeof QuestionOption.Type;

export const Question = Schema.Struct({
  question: Schema.String,
  header: Schema.String,
  options: Schema.Array(QuestionOption),
  multiSelect: Schema.Boolean,
});
export type Question = typeof Question.Type;

export const QuestionRequest = Schema.Struct({
  kind: Schema.Literal("question"),
  ...RequestFields,
  questions: Schema.Array(Question),
  /**
   * A form the agent asked the person to fill in (an ACP elicitation): only a person's own answer
   * reaches it, never an orchestrator's, a helper's or a hook's. Only a session the control plane
   * opened with `HostSessionOpen.personAnswersForms` asks one, so a peer that would drop this field
   * never gets one.
   */
  personOnly: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The agent's message over a form with no fields (`personOnly`), drawn as the agent's words in
   * the card, apart from Gram's own step that continues or declines it.
   */
  formMessage: Schema.optionalKey(Schema.String),
});
export type QuestionRequest = typeof QuestionRequest.Type;

export const PlanRequest = Schema.Struct({
  kind: Schema.Literal("plan"),
  ...RequestFields,
  plan: Schema.String,
  planFilePath: Schema.optionalKey(Schema.String),
});
export type PlanRequest = typeof PlanRequest.Type;

export const PendingRequest = Schema.Union([ApprovalRequest, QuestionRequest, PlanRequest]);
export type PendingRequest = typeof PendingRequest.Type;

export const ApprovalAnswer = Schema.Struct({
  kind: Schema.Literal("approval"),
  decision: Schema.Literals(["allow", "deny"]),
  scope: ApprovalScope,
  /** Deny reason or guidance passed back to the agent. */
  message: Schema.optionalKey(Schema.String),
});
export type ApprovalAnswer = typeof ApprovalAnswer.Type;

export const QuestionAnswer = Schema.Struct({
  kind: Schema.Literal("question"),
  /** Keyed by `Question.question`; values are selected option labels or free text. */
  answers: Schema.Record(Schema.String, Schema.Array(Schema.String)),
});
export type QuestionAnswer = typeof QuestionAnswer.Type;

export const PlanAnswer = Schema.Struct({
  kind: Schema.Literal("plan"),
  decision: Schema.Literals(["approve", "reject"]),
  /** Mode to switch to on approval (Claude: `acceptEdits` by default). */
  mode: Schema.optionalKey(PermissionMode),
  message: Schema.optionalKey(Schema.String),
});
export type PlanAnswer = typeof PlanAnswer.Type;

export const RequestAnswer = Schema.Union([ApprovalAnswer, QuestionAnswer, PlanAnswer]);
export type RequestAnswer = typeof RequestAnswer.Type;

export const PlanItemStatus = Schema.Literals(["pending", "inProgress", "completed", "cancelled"]);
export type PlanItemStatus = typeof PlanItemStatus.Type;

export const PlanItem = Schema.Struct({
  content: Schema.String,
  status: PlanItemStatus,
  /** Present-tense label while in progress ("Running tests"). */
  activeForm: Schema.optionalKey(Schema.String),
});
export type PlanItem = typeof PlanItem.Type;

export const TokenUsage = Schema.Struct({
  inputTokens: Schema.Int,
  outputTokens: Schema.Int,
  cacheReadTokens: Schema.optionalKey(Schema.Int),
  cacheWriteTokens: Schema.optionalKey(Schema.Int),
  reasoningTokens: Schema.optionalKey(Schema.Int),
});
export type TokenUsage = typeof TokenUsage.Type;

/**
 * A turn's main-conversation cache writes by the lifetime the agent asked for. Claude Code chooses
 * a five-minute or one-hour TTL per request; this is the only evidence of which one a thread has.
 * Counts only.
 */
export const CacheWriteSplit = Schema.Struct({
  fiveMinute: Schema.Int,
  oneHour: Schema.Int,
});
export type CacheWriteSplit = typeof CacheWriteSplit.Type;

/** Tokens plus the context meter and cost ticker inputs. */
export const UsageSummary = Schema.Struct({
  /** Cumulative for the turn: the in/out display. */
  tokens: TokenUsage,
  /** Known lower bound when cumulative telemetry lacked a trustworthy baseline or reset. */
  partial: Schema.optionalKey(Schema.Boolean),
  /** Provenance for normalized Codex request deltas; absent when Codex gave no request basis. */
  telemetryVersion: Schema.optionalKey(
    Schema.Literals(["codex-request-delta-v1", "codex-last-request-v1"]),
  ),
  /** The model's window, or the smaller size the agent compacts at where it reports one (Claude). */
  contextWindow: Schema.optionalKey(Schema.Int),
  /**
   * The context size at which the agent compacts by itself, somewhat below `contextWindow`. Absent
   * where it doesn't report one (all but Claude) or never compacts by itself.
   */
  compactsAt: Schema.optionalKey(Schema.Int),
  /**
   * The latest request's whole prompt (input plus cache read and write), what the context meter
   * compares to `contextWindow`. Absent for agents that don't report per request.
   */
  contextTokens: Schema.optionalKey(Schema.Int),
  /** The whole thread so far, added up across its agent sessions. */
  costUsd: Schema.optionalKey(Schema.Number),
  /** `costUsd` includes a guess at the running turn, which the agent prices only once it ends. */
  costEstimated: Schema.optionalKey(Schema.Boolean),
  /** The turn's cache writes by TTL, when the agent reports them (Claude). */
  cacheWrites: Schema.optionalKey(CacheWriteSplit),
  /**
   * Epoch ms the input of the turn's last main request reached the agent: the turn's start, or a
   * later tool result or steer. Never after that request started, so a cache entry it wrote or read
   * lives at least until this plus its TTL. Absent while the turn runs.
   */
  lastRequestAt: Schema.optionalKey(Schema.Number),
});
export type UsageSummary = typeof UsageSummary.Type;

/**
 * Totals for one subagent run, keyed by the tool call that spawned it, as reported by the agent
 * while it runs and when a backgrounded one reports back. Each snapshot is the whole run so far, so
 * a later one replaces the one before it rather than adding to it. A foreground subagent's final
 * totals also arrive with its tool result (`TaskOutput`), which is the richer source; this is what
 * a running or backgrounded one has instead.
 */
export const SubagentUsage = Schema.Struct({
  /** The `Task`/`Agent` tool call this run belongs to. */
  toolCallId: Schema.String,
  status: Schema.Literals(["running", "completed", "failed", "stopped"]),
  /** Whole-run tokens; the agent reports no input/output split for a subagent. */
  totalTokens: Schema.optionalKey(Schema.Int),
  toolUses: Schema.optionalKey(Schema.Int),
  durationMs: Schema.optionalKey(Schema.Int),
  /**
   * Epoch ms the adapter saw the run start, repeated on every snapshot, so a running one can show a
   * live elapsed time. Absent where the agent reports no start.
   */
  startedAt: Schema.optionalKey(Schema.Int),
  /** The agent type spawned, e.g. `Explore`, when the agent names one. */
  subagentType: Schema.optionalKey(Schema.String),
  lastToolName: Schema.optionalKey(Schema.String),
  /**
   * A one-line status for the run's row while it works. Never its final report: that is the
   * transcript's job, and it has no length bound.
   */
  summary: Schema.optionalKey(Schema.String),
});
export type SubagentUsage = typeof SubagentUsage.Type;

/** What sort of work a background task is, from the agent's own task type. */
export const BackgroundTaskKind = Schema.Literals([
  "subagent",
  "shell",
  "workflow",
  "mcp",
  "other",
]);
export type BackgroundTaskKind = typeof BackgroundTaskKind.Type;

/**
 * Work the agent has running in the background, which outlives the turn that started it: a
 * backgrounded subagent, a `run_in_background` shell (or one the CLI moved there when it outran its
 * timeout). Housekeeping tasks and watchers are left out.
 */
export const BackgroundTask = Schema.Struct({
  /** The agent's id for it, which `thread.stopTask` takes. */
  taskId: Schema.NonEmptyString,
  kind: BackgroundTaskKind,
  /** What the caller said it's for: a subagent's description, a Bash call's `description`. */
  description: Schema.String,
  /** A shell's command line, from the tool call that started it. */
  command: Schema.optionalKey(Schema.String),
  /** The agent type of a subagent, e.g. `Explore`. */
  subagentType: Schema.optionalKey(Schema.String),
  /** The tool call that started it, whose card the transcript shows. */
  toolCallId: Schema.optionalKey(Schema.String),
  /** Epoch ms the adapter first saw it running; the agent reports no start time. */
  startedAt: Schema.Int,
});
export type BackgroundTask = typeof BackgroundTask.Type;

/** A running background shell's output tail, at most its last 8 KiB, as the adapter last read it. */
export const BackgroundOutput = Schema.Struct({
  /** The `BackgroundTask` it is the output of. */
  taskId: Schema.NonEmptyString,
  /** The tool call that started it. */
  toolCallId: Schema.optionalKey(Schema.String),
  output: Schema.String,
});
export type BackgroundOutput = typeof BackgroundOutput.Type;
