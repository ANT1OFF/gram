import { fieldsOf } from "@gram/contracts";

import { isToolPart, toolNameOf, type MessagePart } from "./parts";

export interface AnsweredQuestion {
  readonly question: string;
  readonly answer: string;
}

const NONE: ReadonlyArray<AnsweredQuestion> = [];

/** What an `AskUserQuestion` call asked the person and what they answered; none while it waits. */
export const answeredQuestionsOf = (part: MessagePart): ReadonlyArray<AnsweredQuestion> => {
  if (!isToolPart(part) || part.state !== "output-available") return NONE;
  if (toolNameOf(part) !== "AskUserQuestion") return NONE;
  return [...fieldsOf(fieldsOf(part.output).get("answers"))].flatMap(([question, given]) => {
    const answer = (Array.isArray(given) ? given : [given])
      .filter((each) => typeof each === "string")
      .join(", ")
      .trim();
    return answer === "" ? [] : [{ question, answer }];
  });
};

/** Answered questions as a chat has them: what the agent asked, then the person's answer. */
export function AnsweredQuestions({
  questions,
}: {
  readonly questions: ReadonlyArray<AnsweredQuestion>;
}) {
  return questions.map(({ question, answer }) => (
    <div key={question} data-testid="answered-question" className="flex flex-col gap-3">
      <p className="whitespace-pre-wrap">{question}</p>
      <p className="ml-auto w-fit max-w-full rounded-lg bg-(--bubble-bg) px-4 py-3 whitespace-pre-wrap">
        {answer}
      </p>
    </div>
  ));
}
