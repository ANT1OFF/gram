import type { QuestionRequest, ThreadId } from "@gram/contracts";
import { Check, MessageCircleQuestion } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { formatKeys } from "@/keyboard/registry";
import { cn } from "@/lib/utils";
import { SendAnswer } from "@/orchestration/ask-choices";

import AgentFormCard from "./agent-form-card";
import { NO_CHOICE, choiceAnswer, type Choice } from "./choice-model";
import { CardShell, ChoiceList } from "./request-cards";
import { useRespond } from "./use-respond";

/**
 * A request's question card: an agent's form (`QuestionRequest.personOnly`) as `AgentFormCard`,
 * any other question as `QuestionCard`. Loaded only once a question is asked, so the first paint
 * carries neither.
 */
export default function QuestionCards({
  threadId,
  request,
}: {
  threadId: ThreadId;
  request: QuestionRequest;
}) {
  return request.personOnly === true ? (
    <AgentFormCard threadId={threadId} request={request} />
  ) : (
    <QuestionCard threadId={threadId} request={request} />
  );
}

export function QuestionCard({
  threadId,
  request,
}: {
  threadId: ThreadId;
  request: QuestionRequest;
}) {
  const { respond, pending } = useRespond(threadId, request);
  const [choices, setChoices] = useState<Record<string, Choice>>({});

  const answerFor = (question: string) => choiceAnswer(choices[question] ?? NO_CHOICE);
  const complete = request.questions.every((q) => answerFor(q.question).length > 0);

  const submit = () =>
    void respond({
      kind: "question",
      answers: Object.fromEntries(
        request.questions.map((q) => [q.question, answerFor(q.question)]),
      ),
    });

  const [index, setIndex] = useState(0);
  const count = request.questions.length;
  const page = Math.min(index, count - 1);
  const q = request.questions[page];
  const last = page === count - 1;

  return (
    <CardShell
      testId="question-card"
      requestId={request.id}
      icon={<MessageCircleQuestion aria-hidden className="size-icon-row text-status-needs-mark" />}
      title="The agent has a question"
      answerKeys
      footer={
        <>
          {last ? (
            <SendAnswer
              testId="question-card-send"
              disabled={!complete || pending}
              title={complete ? undefined : count > 1 ? "Answer each question" : "Pick an answer"}
              label={count > 1 ? "Send answers" : "Send answer"}
              hint={formatKeys("mod+enter")}
              onSend={submit}
            />
          ) : (
            <Button size="sm" data-testid="question-next" onClick={() => setIndex(page + 1)}>
              Next
            </Button>
          )}
          {count > 1 && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="question-previous"
              disabled={page === 0}
              onClick={() => setIndex(page - 1)}
            >
              Previous
            </Button>
          )}
        </>
      }
    >
      {count > 1 && (
        <nav aria-label="Questions" className="mb-3 flex flex-wrap items-center gap-1">
          {request.questions.map((each, i) => (
            <button
              key={each.question}
              type="button"
              aria-current={i === page ? "step" : undefined}
              onClick={() => setIndex(i)}
              className={cn(
                "flex items-center gap-1 rounded-sm border border-transparent bg-muted px-1.5 py-0.5 text-meta text-muted-foreground phone:min-h-11 phone:px-3",
                i === page && "border-primary bg-primary/10 text-foreground",
              )}
            >
              {answerFor(each.question).length > 0 && (
                <Check aria-hidden className="size-icon-row" />
              )}
              {each.header}
            </button>
          ))}
          <span className="ml-auto text-meta text-muted-foreground">
            {page + 1} of {count}
          </span>
        </nav>
      )}
      {q && (
        <fieldset key={q.question} className="space-y-1.5">
          <legend className="mb-1">
            {count === 1 && (
              <span className="mr-2 rounded-sm bg-muted px-1 text-meta text-muted-foreground">
                {q.header}
              </span>
            )}
            {q.question}
          </legend>
          <ChoiceList
            question={q.question}
            options={q.options}
            multiSelect={q.multiSelect}
            value={choices[q.question] ?? NO_CHOICE}
            onChange={(choice) => setChoices((prev) => ({ ...prev, [q.question]: choice }))}
            hints
          />
        </fieldset>
      )}
    </CardShell>
  );
}
