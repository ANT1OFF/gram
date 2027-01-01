import type { ToolAudience } from "@gram/agents";
import {
  AppToolError,
  ORCHESTRATOR_HAS_NO_PR,
  type AppToolDescriptor,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type { DecisionQuestion } from "../embedding/decision-hook.ts";
import type { ApprovalReach } from "../runtime/answer-reach.ts";
import type { MergeDecisionTarget } from "./merge-decisions.ts";

type ToolInput = Schema.Codec<unknown, unknown>;

/** What the gate decided about one call, for a handler whose result depends on it. */
export interface AppToolCall {
  /**
   * The user approved this call on a card (`true`), or the gate let it through without one
   * (`false`); absent when the binding has no gate, as a scripted test call has none.
   */
  readonly carded?: boolean | undefined;
}

/**
 * Why a call the workspace's `full` autonomy would otherwise make without a card still asks the
 * user (a merge on a PR Gram couldn't confirm is the worker's own), said to each who reads it.
 */
export interface AskedDespiteAutonomy {
  /** Under the card's text: what full auto covers, why this call isn't covered, what approving does. */
  readonly user: string;
  /** For the calling agent, in its result however the card is answered: the reason and its fix. */
  readonly agent: string;
  /** A few words for the orchestrator's ledger line, ahead of the card's text so they survive a cut. */
  readonly tag: string;
}

/**
 * What makes a call's card the same decision as another's (`sharedCard`), and when it no longer
 * needs one.
 */
export interface SharedCard {
  /**
   * Calls of the same tool with equal keys are the same decision: while one's card waits, or its
   * approved call runs, the other raises none and does nothing. The key names everything the
   * decision covers, the caller included, so one caller's answer never stands for another's.
   */
  readonly key: string;
  /**
   * Completes once the call has nothing left to act on (its pull request merged or closed), with
   * what the waiting agent is told. Its card is then withdrawn and the call refused; absent, a card
   * waits for its answer.
   */
  readonly moot?: Effect.Effect<string>;
}

/**
 * A tool definition before it's bound to a thread. `T` is what a call acts on: its decoded input,
 * or what `resolve` makes of it.
 */
export interface AppToolDefinition<S extends ToolInput = ToolInput, T = S["Type"]> {
  readonly descriptor: AppToolDescriptor;
  /**
   * An object schema with at least one field, even if optional: `Schema.Struct({})` has no object
   * JSON Schema, so neither the Claude nor the HTTP MCP transport can list the tool.
   */
  readonly input: S;
  /** Refuse unknown argument keys instead of dropping them, before target resolution or approval. */
  readonly rejectExcessProperties?: true;
  /**
   * What the call acts on, worked out once from the decoded input before any card is raised, so
   * the card's `describe` and `handle` see the same target: one read after the user answered could
   * name another PR or thread than the card did. A failure fails the call with no card. It reads
   * only. Absent, both get the decoded input.
   */
  resolve?(threadId: ThreadId, input: S["Type"]): Effect.Effect<T, AppToolError>;
  /** Also require `resolve` to succeed in the bound approval query; its errors must refuse, not ask. */
  readonly approvalRequiresResolvedTarget?: true;
  handle(threadId: ThreadId, input: T, call: AppToolCall): Effect.Effect<unknown, AppToolError>;
  /** The approval card's text for a call, e.g. naming the target thread; defaults to the description. */
  describe?(threadId: ThreadId, input: T): Effect.Effect<string>;
  /**
   * The approval card's question for a call, in place of "Allow <tool>?", for a tool whose name
   * says less than what it does (e.g. "Send worker to Example?"). One short line ending in "?".
   */
  title?(threadId: ThreadId, input: T): Effect.Effect<string>;
  /** The threads the tool is bound for; absent means every thread. */
  readonly audience?: ReadonlyArray<ToolAudience>;
  /**
   * Bound only for a thread that sends its answers (`sendsReplies`), through the registry's
   * `replying`.
   */
  readonly replies?: true;
  /**
   * Whether this call needs an approval card, when the class can't say: `false` lets a
   * *crossThread* call through (delegation), `true` raises a card for a class that normally has
   * none. An *outward* tool is never asked (`approvalFor`). `target` is what `resolve` made of the
   * input, the one the card and `handle` see, so a check that must agree with them reads that.
   */
  needsApproval?(threadId: ThreadId, input: S["Type"], target: T): Effect.Effect<boolean>;
  /**
   * The one way an *outward* call goes without its card: the user set
   * the workspace's autonomy to `full`, and the caller is its orchestrator acting on a worker it
   * spawned. A tool that may be delegated like that says so by carrying this check, which answers
   * through `fullAutonomyAllows` in `orchestration/rules.ts` and reads only, since a gate may ask
   * twice. `target` is what `resolve` made of the input, the one `handle` acts on, so the check can
   * hold the delegation to what is acted on and not only to the thread named. It is read for an
   * `outward` tool alone, only `true` lets a call through, and `needsApproval` still never relaxes
   * that class.
   */
  delegatedAtFullAutonomy?(threadId: ThreadId, input: S["Type"], target: T): Effect.Effect<boolean>;
  /**
   * When `delegatedAtFullAutonomy` said no and a card is raised: why, if full autonomy would have
   * covered the call but for something about it. Messaging only; it never changes the verdict.
   */
  whyAsked?(threadId: ThreadId, target: T): Effect.Effect<AskedDespiteAutonomy | undefined>;
  /**
   * When `delegatedAtFullAutonomy` said no and its class's card would go up: a refusal for the
   * calling agent instead, when it can make the call go through without the user itself (check the
   * PR's branch out in its worktree), or there is nothing to act on (a merged PR). It only ever
   * refuses: `undefined`, a failure or a slow answer raise the card as before.
   */
  refuseInsteadOfAsking?(threadId: ThreadId, target: T): Effect.Effect<string | undefined>;
  /**
   * When a card would go up: what makes it the same decision as another call's (`SharedCard`), and
   * when it is moot. An identical call joins the waiting card and returns at once without acting
   * (`askedElsewhere`). It never lets a call through without a card: an answer applies to the call
   * it was given on alone. A failure shares nothing.
   */
  sharedCard?(threadId: ThreadId, target: T): Effect.Effect<SharedCard | undefined>;
  /**
   * Told how the ask for a call ended: it was answered (by the mode too, where that asks nobody),
   * or its card went with nobody's answer, as the agent gave up on the call, its turn ended or
   * Gram withdrew it.
   */
  cardEnded?(threadId: ThreadId, target: T, how: "answered" | "unanswered"): Effect.Effect<void>;
  /**
   * Every call raises a card for that call alone, in every mode, for every audience and at every
   * autonomy: `bypassPermissions`, an earlier answer and `delegatedAtFullAutonomy` don't lift it,
   * and `needsApproval` isn't read. For a call that publishes what only the user can vouch for,
   * such as an issue on a shared repo that may carry context from the conversation.
   */
  readonly alwaysAsks?: true;
  /**
   * Who may approve this tool's card (`ApprovalReach`): `deployment` for a call that does what only
   * the deployment may do directly, `localApp` for what only the local app may, `lasting` for one
   * that sets up what goes on after the work at hand (a routine). Absent, anyone who
   * may answer the thread, as for work on the thread itself: a push or a pull request.
   */
  readonly approvalReach?: ApprovalReach;
  /**
   * What a decision hook is asked before this call, where one is configured (`embedding/guard.ts`):
   * the outward action the call is, with what is known of it. Asked after `resolve` and before
   * Gram's own approval, which still applies to a call the hook allows. `undefined` for a call
   * that is no such action (a merge intent dropped, say). Reads nothing.
   */
  decision?(threadId: ThreadId, target: T): Pick<DecisionQuestion, "action" | "detail"> | undefined;
  /**
   * The pull request whose merge this call decides, for `pr_merge_decisions`: Gram's card or the
   * host refusing the call is recorded against it (`merge-decisions.ts`). Reads nothing.
   */
  mergeDecisionOf?(threadId: ThreadId, target: T): MergeDecisionTarget | undefined;
  /**
   * A call the decision hook decided (`decision`, with the hook on) raises no card of Gram's own:
   * the host's answer, and the card it asked a person for, is the approval. For an action on the
   * host's own things, such as a reply in a conversation it owns. Where no hook decided the call,
   * `needsApproval` and the class answer as without it.
   */
  readonly hostDecides?: true;
  /**
   * What the card's details show for a call, when what runs isn't the input as sent (an issue as
   * composed and redacted, footer included); the input in the schema's encoding when absent.
   */
  cardDetails?(input: T): Readonly<Record<string, unknown>>;
}

export const defineAppTool = <S extends ToolInput, T = S["Type"]>(tool: AppToolDefinition<S, T>) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- forgets a tool's own input type so tools can share a list; the registry only calls `handle` with what `input` decoded
  tool as unknown as AppToolDefinition;

/** The tools that act on the calling thread's own PR, which an orchestrator hasn't got. */
export const OWN_PR_AUDIENCE: ReadonlyArray<ToolAudience> = ["plain", "worker"];

/** Refuses `tool` on an orchestrator's thread, which follows no PR of its own. */
export const refuseOrchestratorPr = (tool: string, thread: Pick<Thread, "role">) =>
  thread.role === "orchestrator"
    ? Effect.fail(new AppToolError({ tool, message: ORCHESTRATOR_HAS_NO_PR }))
    : Effect.void;

/** A service failure as the tool's error, keeping its message. */
export const failed =
  (tool: string) =>
  (e: { readonly message: string }): AppToolError =>
    new AppToolError({ tool, message: e.message });

/** Definitions in the order every transport lists them: by tool name. */
export const byToolName = (a: AppToolDefinition, b: AppToolDefinition): number => {
  const left = a.descriptor.name;
  const right = b.descriptor.name;
  return left < right ? -1 : left > right ? 1 : 0;
};
