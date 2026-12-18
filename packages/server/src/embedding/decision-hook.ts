import { embeddingOn, type Thread } from "@gram/contracts";
import {
  type DecisionAction,
  type DecisionApproval,
  type DecisionAssignee,
  DecisionRequest,
  DecisionResponse,
  EMBEDDING_WIRE_VERSION,
  type EmbeddingActor,
} from "@gram/contracts/server";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";
import { ENDPOINT_UNUSABLE, type EndpointConfig, ServerConfig } from "../config.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { postJson } from "./endpoint.ts";
import { EventSink } from "./event-sink.ts";
import { ActingPerson } from "./person.ts";

/** How long the endpoint has to answer before the action is refused. */
export const DECISION_TIMEOUT_MS = 10_000;

/** The parts of a thread a decision is asked with. */
export type DecisionSubject = Pick<Thread, "id" | "role" | "workspaceId" | "spawnedBy">;

export interface DecisionQuestion {
  readonly action: DecisionAction;
  readonly initiator: "agent" | "person";
  readonly thread: DecisionSubject;
  readonly detail: Readonly<Record<string, unknown>>;
  /** Set on the second call, after a person approved what the first call answered `ask` to. */
  readonly approval?: DecisionApproval;
}

export interface Decided {
  /** The call's id, as the endpoint and the event sink saw it. */
  readonly id: string;
  readonly decision: "allow" | "refuse" | "ask";
  readonly reason?: string;
  readonly assignees?: ReadonlyArray<DecisionAssignee>;
  readonly title?: string;
  /**
   * Nobody decided: the endpoint couldn't be asked, was slow or answered something unreadable, or
   * can't be used at all. The action is refused, but no policy refused it.
   */
  readonly unavailable?: true;
}

export interface DecisionHookShape {
  /** Whether anything is asked: an endpoint is configured and hosted features are on. */
  readonly enabled: Effect.Effect<boolean>;
  /** Asks about one action. Never fails: what can't be asked is refused, with why. */
  decide(question: DecisionQuestion): Effect.Effect<Decided>;
}

/**
 * How many cards one action raises at most: the hook asks again when someone it doesn't name
 * answered, so an answer from anyone else neither lets the action through nor ends it.
 */
export const CARDS_PER_ACTION = 5;

/** Why an action is refused once its cards are spent with no answer the hook takes. */
export const ASKED_TOO_OFTEN =
  "It was answered too many times by people who may not approve it, so it was not done.";

/** What the endpoint being unreachable, slow or unreadable is said as. */
export const DECISION_UNAVAILABLE =
  "Gram couldn't reach the host's decision service; nothing was done, and no policy decided it.";

/** What the agent is told after `DECISION_UNAVAILABLE`, in place of `REFUSAL_FOR_AGENT`. */
export const UNAVAILABLE_FOR_AGENT = "Tell the user; retry later if still needed.";

/** A refusal as a person and an agent read it. */
export const refusalText = (action: DecisionAction, reason: string | undefined): string =>
  reason === DECISION_UNAVAILABLE
    ? `Not done (${action}): ${reason}`
    : `Refused by policy (${action})${reason === undefined || reason.trim() === "" ? "." : `: ${reason.trim()}`}`;

/**
 * What the agent is told after a refusal, beside its text. The host's reason is about its own
 * workspaces and rules, so the agent passes it on as given rather than reading a cause into it
 * and handing the user a workaround.
 */
export const REFUSAL_FOR_AGENT =
  "The host's policy decided this, not a rule of Gram's, and nothing was done. Tell the user what was refused and the reason as given. Don't guess at another cause or ask the user to work around it; if the reason looks wrong, say it may be a fault on the host's side.";

/** A refusal as the agent that asked reads it. */
export const refusalForAgent = (action: DecisionAction, reason: string | undefined): string =>
  `${refusalText(action, reason)} ${reason === DECISION_UNAVAILABLE ? UNAVAILABLE_FOR_AGENT : REFUSAL_FOR_AGENT}`;

const threadOf = (thread: DecisionSubject): DecisionRequest["thread"] => ({
  id: thread.id,
  ...(thread.workspaceId === undefined ? {} : { workspaceId: thread.workspaceId }),
  role:
    thread.role === "orchestrator"
      ? "orchestrator"
      : thread.spawnedBy !== undefined
        ? "worker"
        : "plain",
  ...(thread.spawnedBy === undefined ? {} : { spawnedByThreadId: thread.spawnedBy.threadId }),
});

const actorOf = (question: DecisionQuestion, person: string | undefined): EmbeddingActor =>
  question.initiator === "person"
    ? { kind: "person", ...(person === undefined ? {} : { id: person }) }
    : { kind: "thread", id: question.thread.id };

const decodeResponse = Schema.decodeUnknownOption(DecisionResponse);
const encodeRequest = Schema.encodeSync(DecisionRequest);

/** The hook over one endpoint, which `on` turns on and off. */
export const makeDecisionHook = (
  endpoint: EndpointConfig,
  on: Effect.Effect<boolean>,
  record: (decided: Decided, request: DecisionRequest) => Effect.Effect<void> = () => Effect.void,
  timeoutMs: number = DECISION_TIMEOUT_MS,
): DecisionHookShape => ({
  enabled: on,
  decide: (question) =>
    Effect.gen(function* () {
      const person = yield* ActingPerson;
      const approval = question.approval;
      const request: DecisionRequest = {
        v: EMBEDDING_WIRE_VERSION,
        id: randomUUID(),
        at: yield* Clock.currentTimeMillis,
        action: question.action,
        initiator: question.initiator,
        actor: actorOf(question, person),
        thread: threadOf(question.thread),
        detail: question.detail,
        ...(approval === undefined ? {} : { approval }),
      };
      const answer = yield* postJson(endpoint, encodeRequest(request), timeoutMs).pipe(
        Effect.map((body) => decodeResponse(body)),
        Effect.catch((error) =>
          Effect.logWarning("decision hook: the endpoint could not be asked").pipe(
            Effect.annotateLogs({ action: question.action, reason: error.message }),
            Effect.as(Option.none<DecisionResponse>()),
          ),
        ),
      );
      const decided: Decided = Option.match(answer, {
        onNone: () => ({
          id: request.id,
          decision: "refuse" as const,
          reason: DECISION_UNAVAILABLE,
          unavailable: true as const,
        }),
        onSome: (response) => ({
          id: request.id,
          decision: response.decision,
          ...(response.reason === undefined ? {} : { reason: response.reason }),
          ...(response.assignees === undefined ? {} : { assignees: response.assignees }),
          ...(response.title === undefined ? {} : { title: response.title }),
        }),
      });
      yield* record(decided, request);
      return decided;
    }),
});

export class DecisionHook extends Context.Service<DecisionHook, DecisionHookShape>()(
  "@gram/server/DecisionHook",
) {
  /** Nothing is asked and everything is allowed: what a server with no endpoint runs. */
  static readonly off: DecisionHookShape = {
    enabled: Effect.succeed(false),
    decide: () => Effect.succeed({ id: "", decision: "allow" }),
  };

  /** From the server's config and settings; `off` with no endpoint configured. */
  static readonly layer: Layer.Layer<DecisionHook, never, ServerConfig | ThreadStore> =
    Layer.effect(
      DecisionHook,
      Effect.gen(function* () {
        const config = yield* ServerConfig;
        if (config.decisionHook === undefined) return DecisionHook.off;
        const store = yield* ThreadStore;
        if (config.decisionHook === ENDPOINT_UNUSABLE) {
          yield* Effect.logError(
            "decision hook: GRAM_DECISION_HOOK_URL or its token can't be used; refusing every action it would be asked about",
          );
          return {
            enabled: store.getSettings.pipe(Effect.map(embeddingOn)),
            decide: () =>
              Effect.succeed({
                id: "",
                decision: "refuse",
                reason: DECISION_UNAVAILABLE,
                unavailable: true,
              }),
          } satisfies DecisionHookShape;
        }
        const sink = yield* Effect.serviceOption(EventSink);
        return makeDecisionHook(
          config.decisionHook,
          store.getSettings.pipe(Effect.map(embeddingOn)),
          (decided, request) =>
            Option.isNone(sink)
              ? Effect.void
              : sink.value.record({
                  type: "decision",
                  threadId: request.thread.id,
                  ...(request.thread.workspaceId === undefined
                    ? {}
                    : { workspaceId: request.thread.workspaceId }),
                  actor: request.actor,
                  data: {
                    id: decided.id,
                    action: request.action,
                    decision: decided.decision,
                    ...(decided.reason === undefined ? {} : { reason: decided.reason }),
                    ...(request.approval === undefined ? {} : { approval: request.approval }),
                  },
                }),
        );
      }),
    );
}

/**
 * The hook when it is on, for a caller that asks only then. `undefined` leaves the caller doing
 * exactly what it did before the hook existed.
 */
export const activeDecisionHook: Effect.Effect<DecisionHookShape | undefined> = Effect.gen(
  function* () {
    const hook = yield* Effect.serviceOption(DecisionHook);
    if (Option.isNone(hook)) return undefined;
    return (yield* hook.value.enabled) ? hook.value : undefined;
  },
);
