import * as Schema from "effect/Schema";
import { AgentKind } from "./agent-kind.ts";
import { TurnId } from "./ids.ts";
import { ReasoningVariant } from "./reasoning-variant.ts";

/**
 * What kind of failure ended a turn, as far as the agent's own error report tells. `gatewayRefused`
 * is a gateway answering that it won't route this request at all (LiteLLM's "No deployments
 * available"), which looks like a rate limit on the wire but never clears by waiting; `costGuard`
 * is a gateway key disabled or restricted by its spending limit, or (`isSpendCap`, HTTP 402) the
 * model API's host refusing the call over a spend cap it keeps.
 */
export const AgentFailureKind = Schema.Literals([
  "rateLimit",
  "auth",
  "modelUnavailable",
  "gatewayRefused",
  "costGuard",
  "network",
  "unknown",
]);
export type AgentFailureKind = typeof AgentFailureKind.Type;

/**
 * A spend cap the model API's host keeps refused the call: `costGuard` answered 402 Payment
 * Required, such as a run's cap. The host's own words say which cap and how far it got, and only a
 * person raising it moves it. Told by its status, so joined machines of any release carry it.
 */
export const isSpendCap = (failure: {
  readonly kind: AgentFailureKind;
  readonly httpStatus?: number | undefined;
}): boolean => failure.kind === "costGuard" && failure.httpStatus === 402;

const SAFETY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "cyberPolicy",
  "bioPolicy",
  "misalignmentPolicyViolation",
]);

/**
 * The provider's safety policy refused the turn, by the agent's code for it (Codex's `cyberPolicy`:
 * "This content was flagged for possible cybersecurity risk"): the model API worked and declined
 * the request itself. Not a crash: the session is still there and takes the next message, but the
 * same request sent again is refused again, so it is never retried as it was. Told by the agent's
 * code, so joined machines of any release carry it.
 */
export const isProviderRefusal = (failure: {
  readonly retryable: boolean;
  readonly code?: string | undefined;
}): boolean =>
  !failure.retryable && failure.code !== undefined && SAFETY_REFUSAL_CODES.has(failure.code);

/**
 * A gateway's refusal of a model it grants the caller no use of ("This agent is not allowed to use
 * the model …", "Your organisation does not allow the model …"), a `modelUnavailable` failure that its status (403) would read as a refused key.
 */
export const MODEL_NOT_GRANTED =
  /not allowed to use (?:the )?model\b|\bdoes not allow the model\b/i;

/** The classified part of an agent's error: no text of the agent's or the API's. */
export const AgentFailure = Schema.Struct({
  kind: AgentFailureKind,
  /** The upstream HTTP status, when the agent reported one. */
  httpStatus: Schema.optionalKey(Schema.Int),
  /** The agent's own name for the error, e.g. Codex's `responseTooManyFailedAttempts`. */
  code: Schema.optionalKey(Schema.String),
  /** Sending the same message again may work; false for a refusal that would only repeat. */
  retryable: Schema.Boolean,
});
export type AgentFailure = typeof AgentFailure.Type;

/**
 * A thread waiting out a provider limit instead of failing (`Thread.limitWait`): `limit` is a
 * subscription limit with a reset time, `backoff` a 429 that said none, retried with a growing delay.
 * Gram resumes the interrupted turn at `resumeAt` unless the user resumes or cancels it first.
 * Opaque, so `Thread`'s declared type names it rather than spelling it out.
 */
export class LimitWait extends Schema.Opaque<LimitWait>()(
  Schema.Struct({
    kind: Schema.Literals(["limit", "backoff"]),
    /**
     * The login the limit belongs to: `agent/profileId` and the machine and opaque login it ran on
     * (`accountOf`), shared by every thread on it.
     */
    account: Schema.String,
    /**
     * Epoch ms the provider said the limit resets. A `backoff` keeps the reset already waited out,
     * if any, which a later reading must pass to count as new.
     */
    resetsAt: Schema.optionalKey(Schema.Number),
    /** Epoch ms Gram resumes the thread: the reset, staggered across the account's threads. */
    resumeAt: Schema.Number,
    /** Epoch ms the thread first stopped on this limit. */
    since: Schema.Number,
    /** Retries made so far on a `backoff` wait; 0 for `limit`. */
    attempt: Schema.Int,
    /** The turn the limit interrupted. */
    turnId: Schema.optionalKey(TurnId),
    /**
     * The user cancelled the wait: nothing resumes it on its own, and what waits behind it stays
     * held, until the user sends or resumes it.
     */
    cancelled: Schema.optionalKey(Schema.Literal(true)),
    /**
     * Epoch ms fresh data showed the limit no longer applies (readings below it, or a turn on the
     * account that went through): the wait ends early, at `resumeAt`, rather than at its reset.
     */
    cleared: Schema.optionalKey(Schema.Number),
    /**
     * Epoch ms a resume before the reset (the user's, an orchestrator's, or Gram's on new
     * evidence) was last tried and the agent refused it again: the wait holds until its reset, and
     * only fresh evidence or a person's or orchestrator's resume tries it sooner.
     */
    refused: Schema.optionalKey(Schema.Number),
    /**
     * What the provider said of it, in its own words without the API's status prefix
     * (`limitDetail`): "You have reached the usage limit of your Claude login."
     */
    detail: Schema.optionalKey(Schema.String),
    /**
     * The backup the thread moves to at `resumeAt` rather than waiting its provider out: the next
     * of its profile's `fallbacks`, opened as a fresh session with the recent turns. An `outage` is
     * a provider that can't be reached, a `limit` one that is out of usage for a while.
     */
    backup: Schema.optionalKey(
      Schema.Struct({
        agent: AgentKind,
        model: Schema.String,
        effort: Schema.optionalKey(ReasoningVariant),
        why: Schema.Literals(["limit", "outage"]),
      }),
    ),
  }),
) {}

const API_PREFIX = /^\s*API Error:\s*(?:Request rejected\s*)?(?:\(?\d{3}\)?)?\s*[·:\-–]?\s*/i;

/**
 * A provider's refusal as a person reads it under a limit wait: its words without `API Error:` and
 * the status code before them, cut to a sentence or two. `undefined` when only the code was said.
 */
export const limitDetail = (error: string): string | undefined => {
  const words = error.replace(API_PREFIX, "").replace(/\s+/g, " ").trim();
  if (words === "" || words.startsWith("{")) return undefined;
  return words.length <= 240 ? words : `${words.slice(0, 239).trimEnd()}…`;
};

/**
 * A limit wait that ended early because fresh data showed the limit no longer applied
 * (`Thread.limitCleared`): when it resumed, and the reset it no longer waited for.
 */
export class LimitCleared extends Schema.Opaque<LimitCleared>()(
  Schema.Struct({
    /** Epoch ms the thread resumed. */
    at: Schema.Number,
    /** Epoch ms the wait was to end at, had the limit held. */
    resetsAt: Schema.optionalKey(Schema.Number),
  }),
) {}

/** The longest `ThreadError.machineLost.during` may be. */
export const MACHINE_LOST_DURING_MAX = 200;

/** The longest `ThreadError.text` may be. */
export const THREAD_ERROR_TEXT_MAX = 300;

/**
 * `ThreadError.code` of a thread whose session didn't open because the work its machine's last stop
 * kept is gone from the remote and its branch there doesn't hold it, so its folder wasn't put back
 * (`thread.restoreFromBranch` makes it from the branch without that work, as a person decides).
 */
export const KEPT_WORK_GONE_CODE = "kept-work-gone";

/**
 * The error a thread's last failed turn ended with, kept until a later turn completes. `text` is
 * Gram's own sentence for the failure, with at most a redacted, clipped excerpt of the
 * agent's message, fit to show anywhere the thread is.
 */
/** The longest label of a `ThreadError.action`. */
export const THREAD_ERROR_ACTION_LABEL_MAX = 40;

/**
 * Where the deployment says a failure is put right, as it supplied it (`GRAM_SPEND_CAP_URL` for a
 * spend cap, `isSpendCap`): a link a person follows, never something Gram does itself.
 */
export const ThreadErrorAction = Schema.Struct({
  label: Schema.String.check(Schema.isMaxLength(THREAD_ERROR_ACTION_LABEL_MAX)),
  url: Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/), Schema.isMaxLength(2000)),
});
export type ThreadErrorAction = typeof ThreadErrorAction.Type;

export const ThreadError = Schema.Struct({
  ...AgentFailure.fields,
  text: Schema.String.check(Schema.isMaxLength(THREAD_ERROR_TEXT_MAX)),
  action: Schema.optionalKey(ThreadErrorAction),
  /** Absent when the agent failed before any turn, e.g. it couldn't start. */
  turnId: Schema.optionalKey(TurnId),
  /** Epoch ms. */
  at: Schema.Number,
  /**
   * The turn was cut off because the joined machine it ran on went away and didn't come back: the
   * machine's name, and the command that was running when it went, if one was. The thread's work
   * up to its last keep comes back with the machine, so the same conversation can carry on.
   */
  machineLost: Schema.optionalKey(
    Schema.Struct({
      machine: Schema.String,
      during: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(MACHINE_LOST_DURING_MAX))),
      /**
       * Epoch ms the thread's machine incident began (`Thread.machineIncident.at`), which a later
       * failure while it lasts keeps: the error's own `at` is that failure's. Absent from errors
       * written before it, whose `at` is the loss's.
       */
      at: Schema.optionalKey(Schema.Number),
    }),
  ),
});
export type ThreadError = typeof ThreadError.Type;

/**
 * `Thread.machineIncident`: the joined machine the thread runs on went away under it, kept apart
 * from `lastError` so the next failure doesn't hide it. Set by a session the machine took with it,
 * and by any failure while the machine is away; cleared only by a turn that completes, or by a
 * resume after it (`thread.resumeAfterMachineLost`). While it is set, every `lastError` written
 * carries it as `machineLost`.
 */
export const MachineIncident = Schema.Struct({
  /** Epoch ms the thread first met it. */
  at: Schema.Number,
  /** The machine's name. */
  machine: Schema.String,
  /**
   * `away`: the machine was offline when the thread needed it, and nothing has given it up yet.
   * `lost`: it didn't come back in time, or came back on a new disk, and the session went with it.
   */
  state: Schema.Literals(["away", "lost"]),
  /** Epoch ms of the last save of the thread's work before it (`savedWork.at`), when there was one. */
  saved: Schema.optionalKey(Schema.Number),
  /** The command that was running when it went, if one was. */
  during: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(MACHINE_LOST_DURING_MAX))),
  /** No turn was open when it went, but a background task or subagent was still at work. */
  background: Schema.optionalKey(Schema.Literal(true)),
});
export type MachineIncident = typeof MachineIncident.Type;

/**
 * `Thread.machineMove`: the joined machine the thread runs on is being replaced under it (a cloud
 * machine reclaimed, a VM moved), and its session waits for the machine to come back on the same
 * disk, to carry on by itself. Not a failure: set when the session starts waiting, cleared when it
 * ends, by the resume or by the move giving up, which then fails as a lost machine does.
 */
export const MachineMove = Schema.Struct({
  /** The machine's name. */
  machine: Schema.String,
  /** Epoch ms the session started waiting. */
  at: Schema.Number,
  /** Epoch ms past which it gives up waiting. */
  until: Schema.Number,
});
export type MachineMove = typeof MachineMove.Type;
