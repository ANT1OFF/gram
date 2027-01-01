import {
  answerKeyTag,
  answerMessage,
  answerQuestion,
  DreamRpcs,
  findQuestion,
  InvalidState,
  keptAnswer,
  markAnswerPending,
  type AgentUnavailable,
  type DeviceNoGrant,
  type SignedTurnGrant,
  type ThreadNotFound,
  QUESTIONS_FILE,
  questionDate,
  type AnswerQuestionResult,
  type QuestionEdit,
  type UserInput,
  type WorkspaceId,
} from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { randomUUID } from "node:crypto";
import { type DeviceTurns, LentDeviceTurns } from "../device/turns.ts";
import { ActingPerson } from "../embedding/person.ts";
import { EventHub, type EventHubShape } from "../events/event-hub.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { logDefects, type Handlers } from "../rpc/handlers/common.ts";
import { personsRuntimes } from "../host/person-wants.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { steerOrSend } from "../runtime/steer-or-send.ts";
import { Dreams } from "./dreams.ts";
import { OrchestrationMemory, type MemoryError } from "./memory.ts";
import { Orchestration } from "./service.ts";
import type { MemoryQuestionsShape } from "./service/memory-questions.ts";
import { makeKeyedLock } from "../git/keyed-lock.ts";

/** Where an answer finds its question and closes it: the store (`Orchestration.memoryQuestions`). */
export type QuestionsFile = Pick<MemoryQuestionsShape, "read" | "modify">;

/** How an answer reaches the orchestrator, apart from the file, so a failure can be tried in a test. */
export interface AnswerDelivery<E> {
  /** Steers or sends the message. It may fail after the runtime has recorded or queued it. */
  readonly deliver: (text: string) => Effect.Effect<AnswerQuestionResult["delivered"], E>;
  /** Whether the orchestrator holds a message carrying `tag`: queued, or anywhere in its transcript. */
  readonly holds: (tag: string) => Effect.Effect<boolean>;
}

export type AnswerOnce = <E>(
  questions: QuestionsFile,
  workspaceId: WorkspaceId,
  input: {
    readonly questionId?: string | undefined;
    readonly question: string;
    readonly answer: string;
  },
  date: string,
  delivery: AnswerDelivery<E>,
  options?: AnswerOnceOptions,
) => Effect.Effect<AnswerQuestionResult, E | MemoryError>;

/** For an answer that must be its own: an embedder's, which is on record as its person's. */
export interface AnswerOnceOptions {
  /**
   * Refuses rather than reports another answer's success: an entry closed already, or one whose
   * earlier answer is on its way, is not this answer's to settle.
   */
  readonly own?: boolean;
  /** Runs under the lock, once this answer is the one that goes, before it is sent. */
  readonly beforeSend?: Effect.Effect<void>;
}

/**
 * The user's answer, delivered once and then closing its entry.
 *
 * The file carries the answer's identity before the answer goes. The still-open entry records the
 * answer and a `Delivery: pending <key>` line, and the message carries the same key. Then the
 * message goes, and only then does the entry close. Whether the orchestrator holds the answer is a
 * search of its whole transcript and queue for that key, which no time passing and no other write
 * can change. It is asked of a pending entry before anything is sent, and after a failed send,
 * because the runtime records or queues an input before the session call that can fail. So:
 * - a send that never got through leaves the entry open with its key, and the retry sends it;
 * - one that got through, or whose close failed, is found by its key and closed, never sent again.
 * A close written first can't be taken back reliably instead: the write is scrubbed, so the file
 * never reads back as written, and another write may land in between. Answers to one question are
 * taken one at a time in a workspace, so two at once can't both go out, whether they name the
 * question by id or by words: the second finds the first's result. One lock for the workspace rather
 * than one per question, since an entry without an id is given one by the first answer's write.
 */
export const makeAnswerOnce = (): AnswerOnce => {
  const locks = makeKeyedLock<WorkspaceId>();
  return (questions, workspaceId, input, date, delivery, options = {}) => {
    const name = input.questionId ?? "That question";
    const read = questions.read(workspaceId);
    const edit = (change: (current: string | undefined) => QuestionEdit) =>
      questions.modify(workspaceId, (current) => {
        const made = change(current);
        return made.ok
          ? Effect.succeed({ content: made.content, result: made.id })
          : Effect.fail(new InvalidState({ message: made.problem }));
      });
    const close = (id: string, answer: string) =>
      edit((current) =>
        answerQuestion(current, { questionId: id, question: input.question, answer }, date),
      ).pipe(Effect.catchTag("InvalidState", () => Effect.void));

    const run = Effect.gen(function* () {
      const entry = findQuestion(yield* read, input);
      if (entry === undefined) {
        return yield* new InvalidState({ message: `${name} isn't in ${QUESTIONS_FILE} any more.` });
      }
      if (!entry.open) {
        if (
          options.own !== true &&
          entry.closedAs === "answered" &&
          entry.answer === keptAnswer(input.answer)
        ) {
          return { questionId: entry.id, delivered: "sent" as const };
        }
        return yield* new InvalidState({ message: `${name} is closed already.` });
      }
      if (entry.pending !== undefined && options.own === true) {
        return yield* new InvalidState({ message: `An answer to ${name} is on its way already.` });
      }
      if (entry.pending !== undefined && (yield* delivery.holds(answerKeyTag(entry.pending)))) {
        yield* close(entry.id, entry.answer ?? input.answer);
        return { questionId: entry.id, delivered: "sent" as const };
      }
      if (options.beforeSend !== undefined) yield* options.beforeSend;
      const key = entry.pending ?? randomUUID().slice(0, 13);
      const id = yield* edit((current) =>
        markAnswerPending(current, { ...input, questionId: entry.id, key }),
      ).pipe(Effect.map(({ result }) => result));
      const text = answerMessage({ id, text: input.question }, input.answer, key);
      const delivered = yield* delivery
        .deliver(text)
        .pipe(
          Effect.catch((error) =>
            Effect.flatMap(delivery.holds(answerKeyTag(key)), (holds) =>
              holds ? Effect.succeed("sent" as const) : Effect.fail(error),
            ),
          ),
        );
      yield* close(id, input.answer);
      return { questionId: id, delivered };
    });
    return locks.withLock(workspaceId, run);
  };
};

/** A queued input that is one or more answers from the Answer button, and nothing else. */
export const isQueuedAnswer = (input: UserInput): boolean =>
  input.origin === undefined &&
  input.notice === undefined &&
  (input.attachments?.length ?? 0) === 0 &&
  /\(answer key [^)]+\)$/.test(input.text);

const answerOnce = makeAnswerOnce();

/** What the desktop app says of the computer an answer was given on, as on `thread.steer`. */
export interface AppsWord {
  readonly deviceGrant?: SignedTurnGrant;
  readonly deviceNone?: DeviceNoGrant;
}

/**
 * The user's answer to one of a workspace orchestrator's questions: steered or sent to the
 * orchestrator once, then its entry closed (`makeAnswerOnce`). The socket's `question.answer` and
 * an embedder's `asks/answer` (`embedding/ask-answer.ts`) both answer through it. The answer is the
 * person's message to the orchestrator, so with `deviceTurns` the grant their desktop app signed for
 * it is checked and binds the turn as a typed message's does. Without one it gives the turn no
 * computer.
 */
export const questionAnswerer =
  (deps: {
    readonly questions: QuestionsFile;
    readonly store: Pick<ThreadStoreShape, "getWorkspace" | "messagesWith">;
    readonly hub: Pick<EventHubShape, "publish">;
    readonly runtimes: Pick<ThreadRuntimesShape, "summaryOf" | "sendOrJoin" | "steer" | "send">;
    readonly deviceTurns?: Pick<DeviceTurns, "sending" | "steering"> | undefined;
  }) =>
  (
    {
      workspaceId,
      questionId,
      question,
      answer,
    }: {
      readonly workspaceId: WorkspaceId;
      readonly questionId?: string | undefined;
      readonly question: string;
      readonly answer: string;
    },
    options?: AnswerOnceOptions,
    app: AppsWord = {},
  ) =>
    Effect.gen(function* () {
      const { questions, store, hub, runtimes, deviceTurns } = deps;
      const person = yield* ActingPerson;
      const { deviceGrant, deviceNone } = app;
      const orchestrator = (yield* store.getWorkspace(workspaceId)).workspace.orchestratorThreadId;
      const summary =
        orchestrator === undefined ? undefined : yield* runtimes.summaryOf(orchestrator);
      if (orchestrator === undefined || summary === undefined) {
        return yield* new InvalidState({
          message: "This workspace has no orchestrator open to take the answer.",
        });
      }
      const delivery: AnswerDelivery<ThreadNotFound | InvalidState | AgentUnavailable> = {
        deliver: (text) => {
          const send = runtimes.sendOrJoin(
            orchestrator,
            { text, author: "user" },
            ({ input }, next) => ({ ...input, text: `${input.text}\n\n${next.text}` }),
            isQueuedAnswer,
          );
          if (deviceTurns === undefined) return steerOrSend(runtimes, orchestrator, { text }, send);
          const steer: ThreadRuntimesShape["steer"] = (threadId, input, steered) =>
            deviceTurns.steering(
              threadId,
              person,
              input,
              deviceGrant,
              (messageId) =>
                runtimes.steer(threadId, input, {
                  ...steered,
                  ...(messageId === undefined ? {} : { messageId }),
                }),
              deviceNone,
            );
          return steerOrSend(
            { ...runtimes, steer },
            orchestrator,
            { text },
            deviceTurns.sending(orchestrator, person, { text }, deviceGrant, send, deviceNone),
          );
        },
        holds: (tag) =>
          Effect.gen(function* () {
            const queued = (yield* runtimes.summaryOf(orchestrator))?.queue.some((item) =>
              item.input.text.includes(tag),
            );
            if (queued === true) return true;
            return (yield* store.messagesWith(orchestrator, [tag], "user")).some((message) =>
              message.parts.some((part) => part.type === "text" && part.text.includes(tag)),
            );
          }),
      };
      const result = yield* answerOnce(
        questions,
        workspaceId,
        { questionId, question, answer },
        questionDate(yield* Clock.currentTimeMillis),
        delivery,
        options,
      );
      yield* hub.publish({ type: "orchestration.changed", workspaceId });
      return result;
    });

/**
 * `dream.*` and `memory.*`: the user's side of dreams and of a workspace's memory.
 * Nothing here is an app tool, which is what keeps adoption, restore and the
 * Memory tab's edits the user's alone. The memory calls work while orchestration is paused, since
 * a pause stops what is sent to the orchestrator, not what the user may fix. `question.answer` is the user's too:
 * the answer is theirs to give, and it closes the entry before the orchestrator reads it.
 */
export const dreamHandlers = Effect.gen(function* () {
  const dreams = yield* Dreams;
  const memory = yield* OrchestrationMemory;
  const store = yield* ThreadStore;
  const hub = yield* EventHub;
  const runtimes = personsRuntimes(
    yield* ThreadRuntimes,
    Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts))?.stops,
  );
  const { memoryQuestions } = yield* Orchestration;
  const deviceTurns = Option.getOrUndefined(yield* Effect.serviceOption(LentDeviceTurns));
  const answerQuestionAsUser = questionAnswerer({
    questions: memoryQuestions,
    store,
    hub,
    runtimes,
    deviceTurns,
  });

  const guard = (workspaceId: WorkspaceId) => Effect.asVoid(store.getWorkspace(workspaceId));

  const changed = (workspaceId: WorkspaceId) =>
    memoryQuestions.settle(workspaceId).pipe(
      Effect.catch((error) => Effect.logWarning("questions.md not read back", error)),
      Effect.andThen(hub.publish({ type: "orchestration.changed", workspaceId })),
    );

  return {
    "dream.automaticStatus": ({ workspaceId }) => dreams.automaticStatus(workspaceId),
    "dream.preview": (input) => dreams.preview(input),
    "dream.start": (input) => dreams.start(input),
    "dream.list": ({ workspaceId }) => dreams.list(workspaceId),
    "dream.review": ({ dreamId }) => dreams.review(dreamId),
    "dream.cancel": ({ dreamId }) => dreams.cancel(dreamId),
    "dream.adopt": ({ dreamId, resolutions, basedOn, outputDigest }) =>
      dreams.adopt(dreamId, { resolutions, basedOn, outputDigest }),
    "dream.merge": ({ dreamId, path }) => dreams.merge(dreamId, path),
    "dream.discard": ({ dreamId }) => dreams.discard(dreamId),
    "dream.revert": ({ dreamId }) =>
      dreams.revert(dreamId).pipe(
        Effect.tap((workspaceId) => changed(workspaceId)),
        Effect.asVoid,
      ),

    "memory.list": ({ workspaceId }) =>
      Effect.andThen(guard(workspaceId), memory.list(workspaceId)),
    "memory.read": ({ workspaceId, path }) =>
      Effect.gen(function* () {
        yield* guard(workspaceId);
        const view =
          path.toLowerCase() === QUESTIONS_FILE
            ? yield* memoryQuestions.view(workspaceId)
            : undefined;
        const content = view ?? (yield* memory.read(workspaceId, path));
        const keptFromWorkers = yield* memory.workerProblem(workspaceId, path);
        return { path, content, ...(keptFromWorkers === undefined ? {} : { keptFromWorkers }) };
      }),
    "memory.write": ({ workspaceId, path, content }) =>
      guard(workspaceId).pipe(
        Effect.andThen(memory.write(workspaceId, path, content)),
        Effect.tap(() => changed(workspaceId)),
      ),
    "memory.delete": ({ workspaceId, path }) =>
      guard(workspaceId).pipe(
        Effect.andThen(memory.remove(workspaceId, path)),
        Effect.tap(() => changed(workspaceId)),
      ),
    "question.answer": ({ deviceGrant, deviceNone, ...input }) =>
      answerQuestionAsUser(input, undefined, {
        ...(deviceGrant === undefined ? {} : { deviceGrant }),
        ...(deviceNone === undefined ? {} : { deviceNone }),
      }),
    "memory.versions": ({ workspaceId }) =>
      Effect.andThen(guard(workspaceId), memory.versions(workspaceId)).pipe(
        Effect.map((versions) =>
          versions.map(({ source, basedOn, ...version }) => ({
            ...version,
            ...(basedOn === undefined ? {} : { basedOn }),
            ...(source === undefined
              ? {}
              : {
                  dreamId: source.dreamId,
                  mode: source.mode,
                  ...(source.summary === undefined ? {} : { summary: source.summary }),
                }),
          })),
        ),
      ),
    "memory.restore": ({ workspaceId, version }) =>
      guard(workspaceId).pipe(
        Effect.andThen(memory.restore(workspaceId, version)),
        Effect.tap(() => changed(workspaceId)),
      ),
  } satisfies Partial<Handlers>;
});

/** The dreams group's handler layer: dreams, a workspace's memory and its questions. */
export const DreamHandlersLive = DreamRpcs.toLayer(
  Effect.map(dreamHandlers, (handlers) => DreamRpcs.of(logDefects(DreamRpcs, handlers))),
);
