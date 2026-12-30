import {
  DISMISS_REASON_MAX,
  type GramUIMessage,
  InvalidState,
  NotFound,
  type ThreadId,
  workerAnswerMessage,
  workerDismissMessage,
  workerRevisedAnswerMessage,
  workerWithdrawnMessage,
  type WorkspaceId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { redactText } from "../../logging/redact.ts";
import type { StoredWorkerQuestion } from "../outbox.ts";
import { onlyWriterOf } from "../../persistence/thread-words.ts";
import {
  NOBODY_KNOWN,
  ofOwn,
  ofPerson,
  ofThread,
  type WordsSource,
} from "../../persistence/words-sources.ts";
import {
  answeredFromMessage,
  isRefusal,
  publicQuestion,
  type QuestionRefusal,
  revisedByUser,
} from "../worker-questions.ts";
import { toolError } from "./kit.ts";

/** A worker's words for a question, trimmed and with secrets redacted. */
export const questionWords = (text: string): string => redactText(text.trim());

/** What the worker is sent once its question is closed: answered, changed, dismissed or withdrawn. */
export const closedQuestionText = (question: StoredWorkerQuestion) =>
  question.withdrawal !== undefined
    ? workerWithdrawnMessage(question, question.withdrawal.how, question.reason ?? "")
    : question.stage === "dismissed"
      ? workerDismissMessage(question, question.reason)
      : (question.revised === true ? workerRevisedAnswerMessage : workerAnswerMessage)(
          question,
          question.answer ?? "",
          question.closedBy === "orchestrator"
            ? { closedBy: "orchestrator", source: question.source ?? "" }
            : { closedBy: "user", recordedBy: question.recordedBy },
        );

/** Why a question was withdrawn when its thread left, in its history's words. */
export const LEFT_REASON = {
  archived: "Its thread was archived.",
  deleted: "Its thread was deleted.",
  detached: "Its thread left its orchestrator.",
  moved: "Its thread moved to another workspace.",
} as const;

/** A withdrawal's reason, redacted, or the tool's refusal when there is none or it is too long. */
export const withdrawReason = (tool: string, reason: string | undefined) => {
  const words = redactText((reason ?? "").trim());
  if (words === "") {
    return Effect.fail(
      toolError(tool, "Say why it no longer needs an answer: the user reads it in its history."),
    );
  }
  if (words.length > DISMISS_REASON_MAX) {
    return Effect.fail(toolError(tool, `Keep the reason to ${DISMISS_REASON_MAX} characters.`));
  }
  return Effect.succeed(words);
};

/** Whose words a closed question holds: its worker's, who asked, and whose closed it. */
export const sourcesOfAnswer = ({
  closedIn,
  threadId,
}: StoredWorkerQuestion): ReadonlyArray<WordsSource> => [
  ofThread(threadId),
  closedIn === undefined
    ? NOBODY_KNOWN
    : "wordsBy" in closedIn
      ? ofPerson(closedIn.wordsBy)
      : ofOwn(closedIn.wordsOf),
];

/** The questions `userAnswers` copies into a message, and whose words come with them. */
export const copiedAnswers = (closed: ReadonlyArray<StoredWorkerQuestion>) => ({
  answers: closed.map(publicQuestion),
  copied: closed.flatMap(sourcesOfAnswer),
});

/** One question's key for its triage timer and its owed notice. */
export const questionTimerKey = (workspaceId: WorkspaceId, questionId: string) =>
  `${workspaceId}\u0000${questionId}`;

/** The move, with whose words it closed the question with; without, nobody can tell. */
export const withClosedIn = (
  moved: StoredWorkerQuestion | QuestionRefusal,
  closedIn: StoredWorkerQuestion["closedIn"],
) => {
  if (isRefusal(moved)) return moved;
  const { closedIn: _, ...rest } = moved;
  return closedIn === undefined ? rest : { ...rest, closedIn };
};

const inWordsBy = (person: string | undefined): StoredWorkerQuestion["closedIn"] =>
  person === undefined ? undefined : { wordsBy: person };

/**
 * The move, with who it was decided for when there is someone, whose words then closed it unless they
 * are an agent's, in the thread `agentIn`.
 */
export const withClosedFor = (
  moved: StoredWorkerQuestion | QuestionRefusal,
  closedFor: StoredWorkerQuestion["closedFor"],
  agentIn?: ThreadId,
) => {
  const next = withClosedIn(
    moved,
    agentIn === undefined ? inWordsBy(closedFor?.person) : { wordsOf: agentIn },
  );
  return isRefusal(next) || closedFor === undefined ? next : { ...next, closedFor };
};

/** The move an agent makes as it records what its user wrote in `message`, as `by`. */
export const recordedFrom = (
  question: StoredWorkerQuestion,
  message: GramUIMessage | undefined,
  answer: string,
  by: "worker" | "orchestrator",
  at: number,
  revises: { readonly closedAt: number | undefined } | undefined,
) => {
  const next =
    revises === undefined
      ? answeredFromMessage(question, answer, by, at)
      : revisedByUser(question, answer, at, revises, by);
  return next === question ? question : withClosedIn(next, inWordsBy(onlyWriterOf(message)));
};

/** A move refused to the user, as the error their surface shows. */
export const userRefusal = (questionId: string, refused: QuestionRefusal) =>
  refused.code === "unknown_question"
    ? new NotFound({ entity: "question", id: questionId, message: refused.refused })
    : new InvalidState({ message: refused.refused });
