import type { ThreadId } from "@gram/contracts";
import { randomUUID } from "node:crypto";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { MergeVetoNotes, type VetoNotes } from "../persistence/merge-default.ts";
import { MergeDecisionAtStake } from "../persistence/pr-merge-decisions.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import {
  ASKED_TOO_OFTEN,
  CARDS_PER_ACTION,
  DECISION_UNAVAILABLE,
  UNAVAILABLE_FOR_AGENT,
  DecisionHook,
  refusalText,
  type DecisionHookShape,
  type DecisionQuestion,
} from "./decision-hook.ts";

/** An action the decision hook, or the person it sent it to, did not let through. */
export class ActionRefused extends Data.TaggedError("ActionRefused")<{
  readonly message: string;
  /** What the agent is told beside `message`; absent, `REFUSAL_FOR_AGENT`. */
  readonly forAgent?: string;
  /**
   * Nobody decided: the hook, the thread or the card couldn't be reached, the card was withdrawn,
   * or only people the hook doesn't take answered it.
   */
  readonly undecided?: true;
  /**
   * What ended it is on the merge record already, where it decided a merge
   * (`MergeDecisionAtStake`): a person's rejection on the host's card, recorded as the card ended,
   * or the exchange's own ending (`endMergeExchange`). Nothing records it again.
   */
  readonly recorded?: true;
}> {}

/** The card a person sees when the hook answers `ask`. */
export interface ActionCard {
  /** The tool's name as the card and the logs have it, `mcp__gram__merge_when_ready`. */
  readonly toolName: string;
  readonly displayName: string;
  readonly description: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/**
 * Lets an action through, or refuses it. Answers whether the hook decided it (`true`: asked, and
 * allowed or approved), or let it through unasked (`false`: no hook, or one that is off).
 */
export type ActionGuard = (
  threadId: ThreadId,
  question: Pick<DecisionQuestion, "action" | "initiator" | "detail">,
  card: Effect.Effect<ActionCard, ActionRefused>,
) => Effect.Effect<boolean, ActionRefused>;

export interface ActionGuardDeps {
  /** `undefined` where no hook is configured: the guard then lets everything through unasked. */
  readonly hook: DecisionHookShape | undefined;
  /** With the merge record's writes where a guarded call may decide a merge. */
  readonly store: Pick<ThreadStoreShape, "getThread"> &
    Partial<Pick<ThreadStoreShape, "reserveMergeRequest" | "endMergeExchange">>;
  readonly runtimes: Pick<ThreadRuntimesShape, "requestApproval">;
}

export { ASKED_TOO_OFTEN, CARDS_PER_ACTION };

/**
 * The guard (`ActionGuard`). Where the call decides a merge (`MergeDecisionAtStake`), its pull
 * request is reserved for the whole exchange with the hook, re-asks and cards included, and
 * released only with how the exchange ended recorded, together (`endMergeExchange`): a crash in
 * between leaves it reserved, and an interruption releases it with nothing decided.
 */
export const makeActionGuard =
  (deps: ActionGuardDeps): ActionGuard =>
  (threadId, question, card) =>
    Effect.gen(function* () {
      const { hook, store } = deps;
      if (hook === undefined || !(yield* hook.enabled)) return false;
      const stake = yield* MergeDecisionAtStake;
      if (stake === undefined) return yield* exchange(deps, hook, threadId, question, card);
      const { reserveMergeRequest, endMergeExchange } = store;
      if (reserveMergeRequest === undefined || endMergeExchange === undefined)
        return yield* Effect.die(new Error("a guarded merge needs the merge record"));
      const exchangeId = `exchange:${randomUUID()}`;
      yield* reserveMergeRequest(exchangeId, threadId, stake).pipe(
        Effect.mapError(
          (unrecorded) =>
            new ActionRefused({
              message: `Gram didn't ask the host's policy about ${question.action}: it couldn't record asking first. ${unrecorded.message}`,
              forAgent: UNAVAILABLE_FOR_AGENT,
              undecided: true,
            }),
        ),
      );
      const notes: VetoNotes = {};
      const end = (refused: ActionRefused | undefined) =>
        endMergeExchange(
          threadId,
          exchangeId,
          refused === undefined || refused.recorded === true
            ? undefined
            : {
                ...stake.pr,
                kind: refused.undecided === true ? "uncertain" : "declined",
                actor: "host",
              },
        ).pipe(Effect.provideService(MergeVetoNotes, notes));
      return yield* exchange(deps, hook, threadId, question, card, notes).pipe(
        Effect.tap(() =>
          stake.defaultAttempt !== undefined
            ? end(undefined).pipe(
                Effect.orElseSucceed(() => false),
                Effect.flatMap((ended) =>
                  ended
                    ? Effect.void
                    : Effect.fail(
                        new ActionRefused({
                          message: "Could not confirm the end of the host decision.",
                          undecided: true,
                        }),
                      ),
                ),
              )
            : end(undefined).pipe(
                Effect.catch((unrecorded) =>
                  Effect.logWarning("a merge's exchange with the host stays reserved").pipe(
                    Effect.annotateLogs({ threadId, error: unrecorded.message }),
                  ),
                ),
              ),
        ),
        Effect.catch((refused) =>
          end(refused).pipe(
            Effect.matchEffect({
              onSuccess: () => Effect.fail(noting(refused, notes.inFlight, true)),
              onFailure: () => Effect.fail(noting(refused, notes.inFlight)),
            }),
          ),
        ),
        Effect.onInterrupt(() =>
          end(
            stake.defaultAttempt === undefined
              ? undefined
              : new ActionRefused({ message: "Interrupted default attempt.", undecided: true }),
          ).pipe(Effect.ignore),
        ),
      );
    });

const noting = (
  refused: ActionRefused,
  inFlight: string | undefined,
  recorded = refused.recorded === true,
): ActionRefused =>
  new ActionRefused({
    message:
      inFlight === undefined || refused.message.includes(inFlight)
        ? refused.message
        : `${refused.message} ${inFlight}`,
    ...(refused.forAgent === undefined ? {} : { forAgent: refused.forAgent }),
    ...(refused.undecided === undefined ? {} : { undecided: refused.undecided }),
    ...(recorded ? { recorded: true as const } : {}),
  });

const exchange = (
  { store, runtimes }: ActionGuardDeps,
  hook: DecisionHookShape,
  threadId: ThreadId,
  question: Parameters<ActionGuard>[1],
  card: Effect.Effect<ActionCard, ActionRefused>,
  notes: VetoNotes = {},
) =>
  Effect.gen(function* () {
    const unavailable = new ActionRefused({
      message: refusalText(question.action, DECISION_UNAVAILABLE),
      forAgent: UNAVAILABLE_FOR_AGENT,
      undecided: true,
    });
    const thread = yield* store.getThread(threadId).pipe(Effect.mapError(() => unavailable));
    const first = yield* hook.decide({ ...question, thread });
    if (first.decision === "allow") return true;
    if (first.decision === "refuse") {
      return yield* new ActionRefused({
        message: refusalText(question.action, first.reason),
        ...(first.unavailable === true ? { undecided: true as const } : {}),
      });
    }
    const shown = yield* card;
    let asking = first;
    for (let round = 0; round < CARDS_PER_ACTION; round++) {
      const answer = yield* runtimes
        .requestApproval(
          threadId,
          "anyone",
          {
            toolName: shown.toolName,
            displayName: shown.displayName,
            input: { ...shown.input },
            description: asking.title ?? shown.description,
            ...(asking.reason === undefined || asking.reason.trim() === ""
              ? {}
              : { decisionReason: asking.reason }),
            suggestions: [],
            scopes: ["once"],
          },
          {
            decisionId: asking.id,
            ...(asking.assignees === undefined ? {} : { assignees: asking.assignees }),
            ...(asking.title === undefined ? {} : { title: asking.title }),
          },
        )
        .pipe(Effect.mapError(() => unavailable));
      if (answer.mergeInFlight !== undefined) notes.inFlight = answer.mergeInFlight;
      const origin = answer.resolution?.origin;
      const why =
        origin === "user"
          ? "A person declined"
          : origin === "runtime"
            ? answer.resolution?.reason.endsWith("-cleanup-failed")
              ? "Gram couldn’t record the answer"
              : "Gram withdrew the card unanswered"
            : "Approval denied without a recorded answerer";
      const notApproved = new ActionRefused({
        message: `${why} (${question.action})${answer.message === undefined ? "." : `: ${answer.message}`}`,
        forAgent: origin === "runtime" ? "Ask again if needed." : "Nothing was done.",
        ...(origin === "user" ? { recorded: true as const } : { undecided: true as const }),
      });
      if (answer.decision !== "allow" && answer.answeredBy === undefined) return yield* notApproved;
      const second = yield* hook.decide({
        ...question,
        thread,
        approval: {
          decisionId: asking.id,
          askId: answer.resolution?.requestId ?? "",
          ...(answer.answeredBy === undefined ? {} : { answeredBy: answer.answeredBy }),
        },
      });
      if (second.decision === "ask") {
        asking = second;
        continue;
      }
      if (answer.decision !== "allow") return yield* notApproved;
      if (second.decision !== "allow") {
        return yield* new ActionRefused({
          message: refusalText(question.action, second.reason ?? "The approval was not accepted."),
          ...(second.unavailable === true ? { undecided: true as const } : {}),
        });
      }
      return true;
    }
    return yield* new ActionRefused({
      message: refusalText(question.action, ASKED_TOO_OFTEN),
      undecided: true,
    });
  });

/** The guard over the server's own hook, store and runtimes, for the handlers that act for a person. */
export const actionGuard: Effect.Effect<ActionGuard, never, ThreadStore | ThreadRuntimes> =
  Effect.gen(function* () {
    return makeActionGuard({
      hook: Option.getOrUndefined(yield* Effect.serviceOption(DecisionHook)),
      store: yield* ThreadStore,
      runtimes: yield* ThreadRuntimes,
    });
  });
