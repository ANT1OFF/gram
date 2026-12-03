import type { QuestionRequest, ThreadId } from "@gram/contracts";
import { Check, MessageCircleQuestion } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { agentLabel } from "@/agents/agent-label";
import { formatKeys } from "@/keyboard/registry";
import { cn } from "@/lib/utils";
import { SendAnswer } from "@/orchestration/ask-choices";
import { useThreadsStore } from "@/stores/threads";

import { NO_CHOICE, choiceAnswer, type Choice } from "./choice-model";
import { CardShell, ChoiceList } from "./request-cards";
import { useRespond } from "./use-respond";

/**
 * An agent's form (`QuestionRequest.personOnly`): the agent's questions in a block of their own,
 * under a line saying the agent wrote them, and its last question, Gram's own step that sends the
 * answers or declines the form, outside that block as the card's Send and Decline buttons. Decline
 * needs nothing filled in. Loaded only once a form is asked, so the first paint never carries it.
 */
export default function AgentFormCard({
  threadId,
  request,
}: {
  threadId: ThreadId;
  request: QuestionRequest;
}) {
  const { respond, pending, refused } = useRespond(threadId, request);
  const agent = useThreadsStore((s) => s.byId[threadId]?.thread.model.agent);
  const asker = agent === undefined ? "The agent" : agentLabel(agent);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [index, setIndex] = useState(0);
  const step = request.questions.at(-1);
  const asked = request.questions.slice(0, -1);
  const [send, decline] = step?.options ?? [];

  const answerFor = (question: string) => choiceAnswer(choices[question] ?? NO_CHOICE);
  const complete = asked.every((q) => answerFor(q.question).length > 0);
  const submit = (stepAnswer: string | undefined) =>
    void respond({
      kind: "question",
      answers: Object.fromEntries([
        ...asked.map((q): [string, string[]] => [q.question, answerFor(q.question)]),
        ...(step === undefined || stepAnswer === undefined
          ? []
          : [[step.question, [stepAnswer]] satisfies [string, string[]]]),
      ]),
    });

  const count = asked.length;
  const page = Math.min(index, count - 1);
  const q = asked[page];
  const last = page >= count - 1;

  return (
    <CardShell
      testId="question-card"
      requestId={request.id}
      icon={<MessageCircleQuestion aria-hidden className="size-icon-row text-status-needs-mark" />}
      title={`${asker} asks you to fill in a form`}
      answerKeys
      footer={
        <>
          {refused !== undefined && (
            <p data-testid="agent-form-refused" role="alert" className="w-full text-destructive">
              {refused}
            </p>
          )}
          {step !== undefined && (
            <p data-testid="agent-form-step" className="w-full font-medium">
              {step.question}
            </p>
          )}
          {last ? (
            <SendAnswer
              testId="question-card-send"
              disabled={!complete || pending}
              title={complete ? undefined : count > 1 ? "Answer each question" : "Pick an answer"}
              label={send?.label ?? "Send"}
              hint={formatKeys("mod+enter")}
              onSend={() => submit(send?.label)}
            />
          ) : (
            <Button size="sm" data-testid="question-next" onClick={() => setIndex(page + 1)}>
              Next
            </Button>
          )}
          {decline !== undefined && (
            <Button
              size="sm"
              variant="outline"
              data-testid="agent-form-decline"
              disabled={pending}
              onClick={() => submit(decline.label)}
            >
              {decline.label}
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
      <p className="mb-2 text-meta text-muted-foreground">
        {asker} wrote this form, not Gram. Don&apos;t enter passwords or keys.
      </p>
      <div data-testid="agent-form-content" className="border-l-2 border-edge pl-2">
        {request.formMessage !== undefined && (
          <p data-testid="agent-form-message" className="whitespace-pre-wrap">
            {request.formMessage}
          </p>
        )}
        {count > 1 && (
          <nav aria-label="Questions" className="mb-3 flex flex-wrap items-center gap-1">
            {asked.map((each, i) => (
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
      </div>
    </CardShell>
  );
}
