import type { ThreadId, WorkspaceId } from "@gram/contracts";
import { ChevronDown, ChevronLeft, ChevronRight, MessageCircleQuestion } from "lucide-react";
import { useId, type KeyboardEvent } from "react";
import { create } from "zustand";

import { Button } from "@/components/ui/button";
import { attr, ringWhenDrawn } from "@/lib/ring-when-drawn";
import { cn } from "@/lib/utils";
import { useOpenThread } from "@/shell/thread-switcher";

import { useAskedQuestions } from "./ask-stack";
import { memoryId } from "./ask-model";
import type { MemoryQuestion } from "./memory-model";
import { briefTitle } from "./needs-you-items";
import { memoryQuestionCard } from "./question-card-model";
import { OpenQuestion, useMemoryQuestionAnswer } from "./question-entry";
import { ROW_GRID } from "./workers-group";

const CARD = "orchestrator-question";

/** The question the card shows, and whether it is folded: the Work list's row turns it to its own. */
const useQuestionInView = create<{ readonly id?: string | undefined; readonly folded: boolean }>()(
  () => ({ folded: false }),
);

/** With the focus in the card, a number picks that choice and ⌘⏎ sends, as its key hints say. */
const answerKeys = (event: KeyboardEvent<HTMLElement>) => {
  const { currentTarget: card, target } = event;
  const modified = event.metaKey || event.ctrlKey;
  if (event.key === "Enter" && modified) {
    event.preventDefault();
    card.querySelector<HTMLElement>('[data-testid="question-send"]')?.click();
    return;
  }
  const typing =
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement && target.type === "text");
  if (typing || modified || event.altKey || !/^[1-9]$/.test(event.key)) return;
  const choice = card.querySelector<HTMLElement>(`[data-choice-index="${Number(event.key) - 1}"]`);
  if (choice === null) return;
  event.preventDefault();
  choice.click();
};

/** The questions a workspace's orchestrator itself has open for the person, oldest first. */
export const useOrchestratorQuestions = (
  workspaceId: WorkspaceId | undefined,
): readonly MemoryQuestion[] => useAskedQuestions(workspaceId).questions;

/**
 * Over an orchestrator's message box while it has a question open for you: the question, answered
 * right there. The work goes on meanwhile, so it folds to one line; several take turns. An answer
 * here, in the Inbox or in the chat closes it everywhere, as all of them read the same list.
 */
export function OrchestratorQuestions({
  workspaceId,
  threadId,
}: {
  workspaceId: WorkspaceId | undefined;
  threadId: ThreadId;
}) {
  const questions = useOrchestratorQuestions(workspaceId);
  if (workspaceId === undefined || questions.length === 0) return null;
  return <QuestionPager workspaceId={workspaceId} threadId={threadId} questions={questions} />;
}

function QuestionPager({
  workspaceId,
  threadId,
  questions,
}: {
  workspaceId: WorkspaceId;
  threadId: ThreadId;
  questions: readonly MemoryQuestion[];
}) {
  const answer = useMemoryQuestionAnswer(workspaceId);
  const { folded, id: picked } = useQuestionInView();
  const fold = (next: boolean) => useQuestionInView.setState({ folded: next });
  const body = useId();
  const ids = questions.map((question) => memoryId(workspaceId, question));
  const at = Math.max(0, ids.indexOf(picked ?? ""));
  const question = questions[at]!;
  const several = questions.length > 1;
  const show = (index: number) => useQuestionInView.setState({ id: ids[index] });
  return (
    <section
      aria-label="Question for you"
      data-testid={CARD}
      data-question={ids[at]}
      onKeyDown={answerKeys}
      className="my-2 flex flex-col rounded-(--radius-md) border border-status-needs-mark bg-card"
    >
      <div className="flex items-center gap-1 py-1 pr-1 pl-3 text-meta">
        <button
          type="button"
          aria-expanded={!folded}
          aria-controls={body}
          onClick={() => fold(!folded)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-1 text-left outline-none focus-visible:focus-ring"
        >
          <MessageCircleQuestion
            aria-hidden
            className="size-icon-row shrink-0 text-status-needs-mark"
          />
          <span className="shrink-0 font-medium">
            {several ? `${questions.length} questions for you` : "Question for you"}
          </span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {folded ? question.text : "The work goes on meanwhile"}
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              "size-icon-chip shrink-0 text-muted-foreground transition-transform duration-(--dur-fast)",
              folded && "-rotate-90",
            )}
          />
        </button>
        {several && !folded && (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Previous question"
              disabled={at === 0}
              onClick={() => show(at - 1)}
            >
              <ChevronLeft aria-hidden />
            </Button>
            <span className="text-muted-foreground tabular-nums">
              {at + 1} of {questions.length}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Next question"
              disabled={at === questions.length - 1}
              onClick={() => show(at + 1)}
            >
              <ChevronRight aria-hidden />
            </Button>
          </>
        )}
      </div>
      <div id={body} hidden={folded} className="max-h-[45dvh] overflow-y-auto px-3 pb-3">
        <OpenQuestion
          key={ids[at]}
          card={memoryQuestionCard(question, at, threadId)}
          compact={false}
          startAnswering
          onAnswer={answer(question)}
          onCancel={() => fold(true)}
          cancelLabel="Later"
        />
      </div>
    </section>
  );
}

/**
 * The same questions at the head of the Work list's Needs you: a row opens the orchestrator's chat
 * on its question, where it is answered.
 */
export function QuestionRows({
  workspaceId,
  orchestrator,
  questions,
}: {
  workspaceId: WorkspaceId;
  orchestrator: ThreadId | undefined;
  questions: readonly MemoryQuestion[];
}) {
  const openThread = useOpenThread();
  return questions.map((question) => {
    const id = memoryId(workspaceId, question);
    return (
      <button
        key={id}
        type="button"
        data-testid="work-question"
        title={question.text}
        disabled={orchestrator === undefined}
        onClick={() => {
          if (orchestrator === undefined) return;
          useQuestionInView.setState({ id, folded: false });
          openThread(orchestrator);
          ringWhenDrawn(`[data-testid="${CARD}"][data-question="${attr(id)}"]`);
        }}
        className={cn(
          ROW_GRID,
          "items-start rounded-xs py-2 text-left outline-none hover:bg-accent focus-visible:focus-ring",
        )}
      >
        <MessageCircleQuestion
          aria-hidden
          className="mt-1 size-3 justify-self-center text-status-needs-mark"
        />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-body text-foreground">
            {briefTitle({ title: question.text, kind: "question" })}
          </span>
          <span className="text-meta text-muted-foreground">Question from the orchestrator</span>
        </span>
      </button>
    );
  });
}
