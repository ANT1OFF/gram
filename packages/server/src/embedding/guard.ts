import type { ThreadId } from "@gram/contracts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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

/**
 * `guard` for a call Gram makes with nobody there to ask (the merge default): the host's allow and
 * refuse stand, and where it would ask a person the call is refused, before any card is raised.
 */
export const refusingHostAsks =
  (guard: ActionGuard): ActionGuard =>
  (threadId, question) =>
    guard(
      threadId,
      question,
      Effect.fail(
        new ActionRefused({
          message:
            "The embedding app would ask a person about this, and Gram didn't make the call.",
        }),
      ),
    );

export interface ActionGuardDeps {
  /** `undefined` where no hook is configured: the guard then lets everything through unasked. */
  readonly hook: DecisionHookShape | undefined;
  readonly store: Pick<ThreadStoreShape, "getThread">;
  readonly runtimes: Pick<ThreadRuntimesShape, "requestApproval">;
}

export { ASKED_TOO_OFTEN, CARDS_PER_ACTION };

export const makeActionGuard =
  ({ hook, store, runtimes }: ActionGuardDeps): ActionGuard =>
  (threadId, question, card) =>
    Effect.gen(function* () {
      if (hook === undefined || !(yield* hook.enabled)) return false;
      const unavailable = new ActionRefused({
        message: refusalText(question.action, DECISION_UNAVAILABLE),
        forAgent: UNAVAILABLE_FOR_AGENT,
      });
      const thread = yield* store.getThread(threadId).pipe(Effect.mapError(() => unavailable));
      const first = yield* hook.decide({ ...question, thread });
      if (first.decision === "allow") return true;
      if (first.decision === "refuse") {
        return yield* new ActionRefused({ message: refusalText(question.action, first.reason) });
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
        });
        if (answer.decision !== "allow" && answer.answeredBy === undefined)
          return yield* notApproved;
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
            message: refusalText(
              question.action,
              second.reason ?? "The approval was not accepted.",
            ),
          });
        }
        return true;
      }
      return yield* new ActionRefused({ message: refusalText(question.action, ASKED_TOO_OFTEN) });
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
