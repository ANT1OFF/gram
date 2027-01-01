import { whileAsking } from "../app-tools/call-limit.ts";
import { AnswerProofRef } from "../embedding/answer-proof.ts";
import type { EventSinkShape } from "../embedding/event-sink.ts";
import { ActingPerson } from "../embedding/person.ts";
import { AnsweringThread, otherAnswerer, withOtherAnswerer } from "./answerer.ts";
import { TurnAnswers } from "./turn-answers.ts";
import {
  type ThreadId,
  RequestId,
  type ApprovalAnswer,
  type AppToolApprovalResolution,
  type PermissionMode,
  type ApprovalRequest,
  type PendingRequest,
  type RequestAnswer,
  RequestNotFound,
  InvalidState,
  type RespondManyResult,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Exit from "effect/Exit";
import { type Runtime, locked, type GetRuntime } from "./runtime-state.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import { randomUUID } from "node:crypto";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { type MergeAtStake, MergeDecisionAtStake } from "../persistence/pr-merge-decisions.ts";
import { MergeVetoNotes, type VetoNotes } from "../persistence/merge-default.ts";
import type { EventHubShape } from "../events/event-hub.ts";
import type { TurnLifecycle } from "./turn-lifecycle.ts";
import type { MessageQueue } from "./message-queue.ts";
import * as Option from "effect/Option";
import {
  ASKED_TOO_OFTEN,
  CARDS_PER_ACTION,
  DECISION_UNAVAILABLE,
  refusalForAgent,
  refusalText,
  type Decided,
  type DecisionHookShape,
} from "../embedding/decision-hook.ts";
import {
  type AskedRequest,
  hookedKey,
  type HookedRequests,
  requestActions,
} from "../embedding/hooked-requests.ts";
import { KEYLESS_ANSWER } from "./card-key.ts";
import { type ApprovalReach, reachRefusal, withheldFromSignedIn } from "./answer-reach.ts";
import { approvalResolution, respondFailure } from "./approval-resolution.ts";
import { sameCard, told } from "./card-answers.ts";
import { type CardsKept, type KeptCards, OnlyAsItIsNow } from "./kept-cards.ts";
import { PERSON_ONLY_REFUSAL, PersonsAnswer } from "./persons-answer.ts";

/** Internal result provenance; client RequestAnswer schemas have no resolution field. */
export type ServerApprovalAnswer = ApprovalAnswer & {
  readonly resolution?: AppToolApprovalResolution;
  /** The signed-in person who answered, where the server knows one (`embedding/person.ts`). */
  readonly answeredBy?: string;
  /** A merge of the pull request this rejection declined was already launched when it was recorded. */
  readonly mergeInFlight?: string;
};

export interface ServerApprovalRequest {
  readonly threadId: ThreadId;
  readonly toolName: string;
  /** Best-effort snapshot at request creation; resolution must not depend on database access. */
  readonly permissionMode?: PermissionMode;
  /** Who may answer it, beyond reaching its thread. */
  readonly reach: ApprovalReach;
  readonly shown?: string;
  readonly answer: Deferred.Deferred<ServerApprovalAnswer>;
  /** The merge it decides, reserved before it was shown (`MergeDecisionAtStake`). */
  readonly merge?: MergeAtStake;
}

/** What the server's own cards, and the answers to any card, read and change beside a `Runtime`. */
export interface ServerApprovalsDeps {
  readonly store: ThreadStoreShape;
  readonly hub: EventHubShape;
  /** The decision hook, where one is configured, and the cards it sent to a person. */
  readonly decisions: DecisionHookShape | undefined;
  readonly hooked: HookedRequests;
  /** The event sink, where one is configured, told who answered a card and how. */
  readonly eventSink: EventSinkShape | undefined;
  readonly getRuntime: GetRuntime;
  readonly serverRequests: Map<RequestId, ServerApprovalRequest>;
  readonly serverApprovalOrigins: Map<RequestId, ThreadId>;
  readonly setStatus: TurnLifecycle["setStatus"];
  readonly pumpDeliveries: MessageQueue["pumpDeliveries"];
  readonly drainQueue: MessageQueue["drainQueue"];
  readonly withSession: MessageQueue["withSession"];
  readonly becomeIdle: (rt: Runtime) => Effect.Effect<void>;
  readonly keptCards: () => KeptCards;
}

interface AskAgain {
  readonly askAgain: Decided;
  readonly action: AskedRequest["actions"][number];
  readonly asked: AskedRequest;
  readonly card: PendingRequest;
}

interface Confirmed {
  readonly answer: RequestAnswer;
  readonly asked: AskedRequest | undefined;
  readonly card: PendingRequest | undefined;
}

export const makeServerApprovals = ({
  store,
  hub,
  decisions,
  hooked,
  eventSink,
  getRuntime,
  serverRequests,
  serverApprovalOrigins,
  setStatus,
  pumpDeliveries,
  drainQueue,
  withSession,
  becomeIdle,
  keptCards,
}: ServerApprovalsDeps) => {
  const askedAgain = new Map<string, number>();
  const clearPendingRequests = (rt: Runtime, reason: string, keep?: CardsKept) =>
    Effect.gen(function* () {
      hooked.forget(rt.threadId, keep === "heldAndHelpers");
      const cancelled: Array<[RequestId, ServerApprovalRequest]> = [];
      for (const [requestId, request] of serverRequests) {
        if (request.threadId !== rt.threadId) continue;
        serverRequests.delete(requestId);
        cancelled.push([requestId, request]);
      }
      yield* Effect.gen(function* () {
        const pending = yield* store.listRequests(rt.threadId);
        const nextBootReadsWhichCutTurnsWaitedOnACard = reason === "runtime-shutdown";
        const stays = ({ id, outlives, helper }: PendingRequest) =>
          nextBootReadsWhichCutTurnsWaitedOnACard
            ? outlives !== undefined
            : (keep === "heldAndHelpers" && helper === true) ||
              (keep !== undefined && keptCards().has(rt.threadId, id));
        const gone = pending.filter((request) => !stays(request));
        if (!nextBootReadsWhichCutTurnsWaitedOnACard) {
          if (gone.length === pending.length) {
            yield* store.clearRequests(rt.threadId);
            keptCards().forget(rt.threadId);
          } else
            yield* Effect.forEach(gone, ({ id }) => store.removeRequest(rt.threadId, id), {
              discard: true,
            });
        }
        for (const [id, threadId] of serverApprovalOrigins) {
          if (threadId === rt.threadId) serverApprovalOrigins.delete(id);
        }
        yield* Effect.forEach(
          gone,
          (request) =>
            hub.publish({
              type: "thread.requestResolved",
              threadId: rt.threadId,
              requestId: request.id,
            }),
          { discard: true },
        );
      }).pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            for (const [requestId, request] of cancelled) {
              const resolution = yield* approvalResolution(
                rt.threadId,
                requestId,
                request.toolName,
                "runtime",
                Exit.isFailure(exit) ? `${reason}-cleanup-failed` : reason,
                request.permissionMode,
              );
              yield* Deferred.succeed(request.answer, {
                kind: "approval",
                decision: "deny",
                scope: "once",
                resolution,
              });
            }
          }),
        ),
      );
    });

  const restoreStatusAfterRequest = (rt: Runtime) =>
    Effect.gen(function* () {
      if ((yield* store.listRequests(rt.threadId)).length > 0) return;
      if (rt.turn !== undefined) return yield* setStatus(rt, "running");
      if (rt.activeWorktreeHook === true) return;
      if (rt.status === "needsApproval") {
        if (rt.session !== undefined && !rt.closing && !rt.reserved) return yield* becomeIdle(rt);
        yield* setStatus(rt, rt.session === undefined ? "cold" : "idle");
        yield* pumpDeliveries(rt);
        yield* drainQueue(rt);
      }
    });

  const requestApproval: ThreadRuntimesShape["requestApproval"] = (
    threadId,
    reach,
    fields,
    decided,
  ) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      const merge = yield* MergeDecisionAtStake;
      const outlives =
        eventSink !== undefined &&
        merge === undefined &&
        decided === undefined &&
        !(yield* OnlyAsItIsNow) &&
        (reach === "anyone" || reach === "lasting")
          ? reach
          : undefined;
      const request: ApprovalRequest = {
        kind: "approval",
        id: RequestId.make(randomUUID()),
        ...fields,
        ...(outlives === undefined ? {} : { outlives }),
      };
      const yes =
        outlives === undefined ? undefined : yield* keptCards().takeYes(threadId, request);
      if (yes !== undefined)
        return {
          kind: "approval" as const,
          decision: "allow" as const,
          scope: "once" as const,
          resolution: yield* approvalResolution(
            threadId,
            request.id,
            fields.toolName,
            "user",
            "approved-before-restart",
          ),
          ...(yes.by === undefined ? {} : { answeredBy: yes.by }),
        };
      const answer = yield* Deferred.make<ServerApprovalAnswer>();
      const unreserved =
        merge === undefined
          ? undefined
          : yield* store
              .reserveMergeRequest(request.id, threadId, merge)
              .pipe(Effect.match({ onSuccess: () => undefined, onFailure: (failed) => failed }));
      if (unreserved !== undefined)
        return {
          kind: "approval" as const,
          decision: "deny" as const,
          scope: "once" as const,
          message: `Gram didn't ask: ${unreserved.message}`,
          resolution: yield* approvalResolution(
            threadId,
            request.id,
            fields.toolName,
            "runtime",
            "merge-reservation-failed",
            undefined,
          ),
        };
      return yield* locked(
        rt,
        Effect.gen(function* () {
          const thread = yield* store
            .getThread(threadId)
            .pipe(Effect.catchCause(() => Effect.succeed(undefined)));
          serverRequests.set(request.id, {
            threadId,
            toolName: fields.toolName,
            answer,
            reach,
            ...(request.shown === undefined ? {} : { shown: request.shown }),
            ...(thread === undefined ? {} : { permissionMode: thread.mode }),
            ...(merge === undefined ? {} : { merge }),
          });
          serverApprovalOrigins.set(request.id, threadId);
          yield* store.putRequest(threadId, request, yield* Clock.currentTimeMillis);
          yield* Effect.logInfo("app tool approval requested").pipe(
            Effect.annotateLogs({
              threadId,
              requestId: request.id,
              toolName: fields.toolName,
              ...(thread === undefined ? {} : { permissionMode: thread.mode }),
              at: yield* Clock.currentTimeMillis,
            }),
            Effect.catchCause(() => Effect.void),
          );
          const withheld = withheldFromSignedIn(reach);
          if (eventSink !== undefined && (decided !== undefined || withheld !== undefined))
            yield* eventSink.noteAsk(
              request.id,
              { ...decided, ...(withheld === undefined ? {} : { withheld }) },
              threadId,
            );
          yield* hub.publish({ type: "thread.request", threadId, request });
          yield* setStatus(rt, "needsApproval");
        }),
      ).pipe(
        Effect.andThen(whileAsking(Deferred.await(answer))),
        Effect.onInterrupt(() =>
          locked(
            rt,
            Effect.gen(function* () {
              const pending = serverRequests.get(request.id);
              if (serverRequests.delete(request.id)) {
                yield* approvalResolution(
                  threadId,
                  request.id,
                  fields.toolName,
                  "runtime",
                  "request-cancelled",
                  pending?.permissionMode,
                );
              }
              if (keptCards().has(threadId, request.id)) return;
              const removed = yield* store.removeRequest(threadId, request.id);
              if (!removed) return;
              serverApprovalOrigins.delete(request.id);
              yield* hub.publish({
                type: "thread.requestResolved",
                threadId,
                requestId: request.id,
              });
              yield* restoreStatusAfterRequest(rt);
            }),
          ),
        ),
        Effect.onExit((exit) =>
          merge === undefined || Exit.isSuccess(exit)
            ? Effect.void
            : store.releaseUnshownRequest(threadId, request.id).pipe(Effect.ignore),
        ),
      );
    });

  const noteAnswer = (threadId: ThreadId, requestId: RequestId, answer: RequestAnswer) =>
    Effect.gen(function* () {
      const answeredBy = yield* ActingPerson;
      const { turn } = yield* getRuntime(threadId);
      if (turn !== undefined) (yield* TurnAnswers).note(turn.id, answeredBy);
      const byThread = yield* AnsweringThread;
      yield* store.addThreadWords(
        threadId,
        byThread === undefined ? { people: [answeredBy] } : { own: [{ of: byThread }] },
      );
      if (eventSink === undefined) return;
      const proof = yield* AnswerProofRef;
      const decision =
        answer.kind === "question"
          ? undefined
          : answer.decision === "allow" || answer.decision === "approve"
            ? ("approve" as const)
            : ("reject" as const);
      yield* eventSink.noteAnswer(
        requestId,
        {
          ...(decision === undefined ? {} : { decision }),
          ...(answeredBy === undefined ? {} : { answeredBy }),
          ...(proof === undefined ? {} : { proof }),
        },
        threadId,
      );
    });
  const unnoteAnswer = (threadId: ThreadId, requestId: RequestId) =>
    eventSink === undefined ? Effect.void : eventSink.noteAnswer(requestId, undefined, threadId);

  const respondToServer = (
    threadId: ThreadId,
    requestId: RequestId,
    answer: RequestAnswer,
    shown?: string,
  ) =>
    Effect.gen(function* () {
      const rt = yield* getRuntime(threadId);
      return yield* locked(
        rt,
        Effect.uninterruptible(
          Effect.gen(function* () {
            const pending = serverRequests.get(requestId);
            if (
              pending === undefined ||
              pending.threadId !== threadId ||
              keptCards().has(threadId, requestId)
            ) {
              return yield* new RequestNotFound({ threadId, requestId });
            }
            if (answer.kind !== "approval") {
              return yield* new InvalidState({
                message: "that request needs an approval answer",
                threadId,
                status: rt.status,
              });
            }
            if (
              pending.reach === "localAppOnly" &&
              (pending.shown === undefined || pending.shown !== shown)
            )
              return yield* new InvalidState({
                message: "Answer from the current approval card.",
                threadId,
                status: rt.status,
              });
            const refused = yield* reachRefusal(pending.reach, answer.decision);
            if (refused !== undefined) {
              return yield* new InvalidState({ message: refused, threadId, status: rt.status });
            }
            const declines = answer.decision === "allow" ? undefined : pending.merge;
            const notes: VetoNotes = {};
            const declined =
              declines === undefined
                ? undefined
                : yield* store
                    .resolveMergeRequest(threadId, requestId, {
                      ...declines.pr,
                      kind: "declined",
                      actor: declines.decliner,
                    })
                    .pipe(
                      Effect.provideService(MergeVetoNotes, notes),
                      Effect.mapError(
                        (unrecorded) =>
                          new InvalidState({
                            message: `Gram couldn't record this rejection on the pull request's merge record, so the card is still open: ${unrecorded.message} Answer it again.`,
                            threadId,
                            status: rt.status,
                          }),
                      ),
                    );
            serverRequests.delete(requestId);
            const answeredBy = yield* ActingPerson;
            yield* noteAnswer(threadId, requestId, answer);
            yield* Effect.gen(function* () {
              if (!(declined ?? (yield* store.removeRequest(threadId, requestId)))) {
                yield* unnoteAnswer(threadId, requestId);
                return yield* new RequestNotFound({ threadId, requestId });
              }
              serverApprovalOrigins.delete(requestId);
              yield* hub.publish({ type: "thread.requestResolved", threadId, requestId });
              if (notes.inFlight !== undefined)
                yield* hub.publish({
                  type: "notify",
                  kind: "info",
                  title: notes.inFlight,
                  threadId,
                });
            }).pipe(
              Effect.onExit((exit) =>
                Effect.gen(function* () {
                  const failed = Exit.isFailure(exit);
                  const resolution = yield* approvalResolution(
                    threadId,
                    requestId,
                    pending.toolName,
                    failed ? "runtime" : "user",
                    failed
                      ? "approval-response-cleanup-failed"
                      : answer.decision === "allow"
                        ? "approved"
                        : "rejected",
                    pending.permissionMode,
                  );
                  yield* Deferred.succeed(pending.answer, {
                    kind: "approval",
                    decision: failed ? "deny" : answer.decision,
                    scope: failed ? "once" : answer.scope,
                    ...(failed ? {} : told(answer.message, notes.inFlight)),
                    ...(failed || notes.inFlight === undefined
                      ? {}
                      : { mergeInFlight: notes.inFlight }),
                    resolution,
                    ...(failed || answeredBy === undefined ? {} : { answeredBy }),
                  });
                }),
              ),
            );
          }),
        ).pipe(Effect.andThen(restoreStatusAfterRequest(rt))),
      );
    });

  const confirmedByHook = (
    threadId: ThreadId,
    requestId: RequestId,
    answer: RequestAnswer,
    shown: string | undefined,
  ) =>
    Effect.gen(function* () {
      const asked = hooked.asked.get(hookedKey(threadId, requestId));
      const card = yield* store.listRequests(threadId).pipe(
        Effect.map((requests) => requests.find((request) => request.id === requestId)),
        Effect.orElseSucceed(() => undefined),
      );
      if (shown !== undefined && card?.shown !== shown)
        return yield* new RequestNotFound({ threadId, requestId });
      if (shown === undefined && card?.shown !== undefined)
        return yield* new InvalidState({ message: KEYLESS_ANSWER, threadId });
      if (
        answer.kind === "approval" &&
        answer.decision === "allow" &&
        card?.kind === "approval" &&
        card.allowWithheld !== undefined
      )
        return yield* new InvalidState({ message: card.allowWithheld, threadId });
      const confirmed = (given: RequestAnswer): Confirmed => ({ answer: given, asked, card });
      if (decisions === undefined || answer.kind !== "approval" || answer.decision !== "allow") {
        return confirmed(answer);
      }
      if (asked === undefined) {
        const governed =
          card === undefined ||
          (card.kind === "approval" &&
            requestActions(card).length > 0 &&
            (yield* decisions.enabled));
        if (!governed) return confirmed(answer);
        return confirmed({
          kind: "approval",
          decision: "deny",
          scope: "once",
          message: "Gram lost this card’s policy check. Approval couldn’t be confirmed. Ask again.",
        });
      }
      const thread = yield* store.getThread(threadId).pipe(Effect.option);
      const answeredBy = yield* ActingPerson;
      for (const each of asked.actions) {
        const decided: Decided = Option.isNone(thread)
          ? { id: "", decision: "refuse", reason: DECISION_UNAVAILABLE }
          : yield* decisions.decide({
              ...each,
              initiator: "agent",
              thread: thread.value,
              approval: {
                decisionId: each.decisionId,
                askId: requestId,
                ...(answeredBy === undefined ? {} : { answeredBy }),
              },
            });
        if (decided.decision === "allow") continue;
        const key = hookedKey(threadId, requestId);
        if (
          decided.decision === "ask" &&
          card !== undefined &&
          (askedAgain.get(key) ?? 0) < CARDS_PER_ACTION - 1
        ) {
          askedAgain.set(key, (askedAgain.get(key) ?? 0) + 1);
          return { askAgain: decided, action: each, asked, card } satisfies AskAgain;
        }
        askedAgain.delete(key);
        const reason =
          decided.decision === "ask"
            ? ASKED_TOO_OFTEN
            : (decided.reason ?? "The approval was not accepted.");
        yield* hub.publish({
          type: "notify",
          kind: "info",
          title: refusalText(each.action, reason),
          threadId,
        });
        return confirmed({
          kind: "approval",
          decision: "deny",
          scope: "once",
          message: refusalForAgent(each.action, reason),
        });
      }
      askedAgain.delete(hookedKey(threadId, requestId));
      return confirmed({ ...answer, scope: "once" });
    });

  const askAgain = (
    threadId: ThreadId,
    requestId: RequestId,
    given: RequestAnswer,
    again: AskAgain,
  ) =>
    withSession(threadId, (rt) =>
      Effect.gen(function* () {
        const key = hookedKey(threadId, requestId);
        const waiting = (yield* store.listRequests(threadId)).find((r) => r.id === requestId);
        if (
          waiting === undefined ||
          !sameCard(waiting, again.card) ||
          hooked.asked.get(key) !== again.asked
        )
          return yield* new RequestNotFound({ threadId, requestId });
        yield* noteAnswer(threadId, requestId, given);
        yield* store.removeRequest(threadId, requestId);
        yield* hub.publish({ type: "thread.requestResolved", threadId, requestId });
        hooked.asked.set(key, {
          ...again.asked,
          actions: again.asked.actions.map((each) =>
            each === again.action ? { ...each, decisionId: again.askAgain.id } : each,
          ),
        });
        const decided = again.askAgain;
        if (eventSink !== undefined)
          yield* eventSink.noteAsk(
            requestId,
            {
              decisionId: decided.id,
              ...(decided.assignees === undefined ? {} : { assignees: decided.assignees }),
              ...(decided.title === undefined ? {} : { title: decided.title }),
            },
            threadId,
          );
        const request: PendingRequest = {
          ...again.card,
          shown: randomUUID(),
          ...(decided.reason === undefined || decided.reason.trim() === ""
            ? {}
            : { decisionReason: decided.reason }),
        };
        yield* store.putRequest(threadId, request, yield* Clock.currentTimeMillis);
        yield* hub.publish({ type: "thread.request", threadId, request });
        yield* setStatus(rt, "needsApproval");
      }),
    );

  const respondToSession = (
    threadId: ThreadId,
    requestId: RequestId,
    given: RequestAnswer,
    shown: string | undefined,
  ) =>
    confirmedByHook(threadId, requestId, given, shown).pipe(
      Effect.flatMap((confirmed) =>
        "askAgain" in confirmed
          ? askAgain(threadId, requestId, given, confirmed)
          : deliverToSession(threadId, requestId, confirmed, given, shown),
      ),
    );

  const deliverToSession = (
    threadId: ThreadId,
    requestId: RequestId,
    confirmed: Confirmed,
    given: RequestAnswer = confirmed.answer,
    shown?: string,
  ) =>
    withSession(threadId, (rt, session) =>
      Effect.gen(function* () {
        if (keptCards().has(threadId, requestId))
          return yield* new RequestNotFound({ threadId, requestId });
        const { answer } = confirmed;
        const waiting = (yield* store.listRequests(threadId)).find(
          (request) => request.id === requestId,
        );
        if (shown === undefined && waiting?.shown !== undefined) {
          return yield* new InvalidState({ message: KEYLESS_ANSWER, threadId, status: rt.status });
        }
        if (
          waiting === undefined ||
          (shown !== undefined && waiting.shown !== shown) ||
          !sameCard(waiting, confirmed.card) ||
          hooked.asked.get(hookedKey(threadId, requestId)) !== confirmed.asked
        ) {
          return yield* new RequestNotFound({ threadId, requestId });
        }
        if (waiting.kind === "question" && waiting.personOnly === true && !(yield* PersonsAnswer))
          return yield* new InvalidState({
            message: PERSON_ONLY_REFUSAL,
            threadId,
            status: rt.status,
          });
        yield* noteAnswer(threadId, requestId, given);
        const thread = yield* store.getThread(threadId).pipe(Effect.option);
        const other = otherAnswerer(yield* ActingPerson, Option.getOrUndefined(thread)?.startedBy);
        yield* session
          .respond(requestId, answer === given ? withOtherAnswerer(answer, other) : answer)
          .pipe(
            Effect.mapError(
              (error) => new InvalidState({ message: error.message, threadId, status: rt.status }),
            ),
            Effect.tapError(() => unnoteAnswer(threadId, requestId)),
          );
        hooked.asked.delete(hookedKey(threadId, requestId));
        if (yield* store.removeRequest(threadId, requestId)) {
          yield* hub.publish({ type: "thread.requestResolved", threadId, requestId });
        }
        const remaining = yield* store.listRequests(threadId);
        if (remaining.length === 0 && rt.turn !== undefined) yield* setStatus(rt, "running");
      }),
    );

  const deliver = (
    threadId: ThreadId,
    requestId: RequestId,
    answer: RequestAnswer,
    shown?: string,
  ) =>
    keptCards().answerOr(threadId, requestId, answer, shown, () =>
      serverApprovalOrigins.has(requestId)
        ? respondToServer(threadId, requestId, answer, shown)
        : respondToSession(threadId, requestId, answer, shown),
    );

  const respond: ThreadRuntimesShape["respond"] = deliver;

  return { clearPendingRequests, requestApproval, respond, noteAnswer };
};

/** What `makeServerApprovals` gives the rest of `ThreadRuntimes`. */
export type ServerApprovals = ReturnType<typeof makeServerApprovals>;

/** What answering many cards at once goes through. */
export interface ApprovalMethodsDeps {
  readonly respond: ServerApprovals["respond"];
}

/** The `ThreadRuntimes` method that answers several cards, each on its own. */
export const makeApprovalMethods = ({
  respond,
}: ApprovalMethodsDeps): Pick<ThreadRuntimesShape, "respondMany"> => ({
  respondMany: (answers) =>
    Effect.forEach(answers, ({ threadId, requestId, answer, shown }) =>
      respond(threadId, requestId, answer, shown).pipe(
        Effect.as<RespondManyResult>({ threadId, requestId, ok: true }),
        Effect.catchCause((cause) =>
          Effect.succeed<RespondManyResult>({
            threadId,
            requestId,
            ok: false,
            error: respondFailure(cause),
          }),
        ),
      ),
    ),
});
