import type { GramUIMessage, ThreadId } from "@gram/contracts";
import { useRef } from "react";

import { useLayoutSync } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { useThreadFeed } from "@/stores/feeds";
import { isToolPart } from "@/thread/parts";
import { retriedCalls } from "@/thread/retried-calls";
import { labelOf, phaseOf, TONE, type StepTone } from "@/thread/turn-timeline-model";

import type { CompanionTask } from "./companion-model";

/** One thing the agent did or is doing, in the words the thread itself uses for it. */
export interface ActivityStep {
  readonly id: string;
  readonly label: string;
  readonly tone: StepTone;
}

const STEPS_MAX = 40;

/**
 * The steps of the agent's latest turn, oldest first: every tool call since the person last
 * spoke, the newest `limit` of them.
 */
export function activitySteps(
  messages: readonly GramUIMessage[],
  limit = STEPS_MAX,
): readonly ActivityStep[] {
  const from = messages.findLastIndex((message) => message.role === "user") + 1;
  return messages
    .slice(from)
    .flatMap((message) => {
      const retried = retriedCalls(message.parts);
      return message.parts.filter(isToolPart).map((part) => {
        const phase = phaseOf(part, retried);
        return { id: part.toolCallId, label: labelOf(part, phase), tone: TONE[phase] };
      });
    })
    .slice(-limit);
}

/** What the activity is at, for the panel's status line and its chip. */
export const activityLine = (
  steps: readonly ActivityStep[],
  tasks: readonly CompanionTask[],
): string => {
  const running = steps.findLast((step) => step.tone === "running");
  if (running !== undefined) return running.label;
  const working = tasks.filter((task) => task.phase === "doing").length;
  if (working > 0) return working === 1 ? "1 task working" : `${working} tasks working`;
  return steps.length === 0 ? "Nothing yet" : "Waiting";
};

const MARK: Record<StepTone, string> = {
  done: "✓",
  running: "•",
  failed: "✕",
  retried: "↻",
  stopped: "–",
};

/** The steps of the thread the companion talks to, as the panel and its footer read them. */
export function useActivity(threadId: ThreadId): readonly ActivityStep[] {
  const messages = useThreadFeed(threadId, (s) => s.messages);
  return activitySteps(messages);
}

/**
 * What the agent is doing, step by step, with the tasks it handed out under it. It follows the
 * newest step while the reader hasn't scrolled away from it.
 */
export function ActivityList({
  steps,
  tasks,
}: {
  steps: readonly ActivityStep[];
  tasks: readonly CompanionTask[];
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutSync(() => {
    const element = scroller.current;
    if (element !== null && pinned.current) element.scrollTop = element.scrollHeight;
  });
  const working = tasks.filter((task) => task.phase === "doing" || task.phase === "needs");
  return (
    <div
      ref={scroller}
      data-testid="companion-activity-list"
      onScroll={(event) => {
        const element = event.currentTarget;
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
      className="flex aspect-[16/10] min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-2.5"
    >
      {steps.length === 0 && working.length === 0 && (
        <p className="m-auto text-center text-meta text-muted-foreground">
          Nothing yet. Steps show here as the agent works.
        </p>
      )}
      {steps.length > 0 && (
        <ol className="flex flex-col gap-1">
          {steps.map((step) => (
            <li
              key={step.id}
              data-testid="companion-activity-step"
              data-tone={step.tone}
              className={cn(
                "flex min-w-0 items-baseline gap-2 text-meta text-muted-foreground",
                step.tone === "running" && "font-semibold text-foreground",
                step.tone === "failed" && "text-status-error",
              )}
            >
              <span aria-hidden className="w-3 shrink-0 text-center font-mono">
                {MARK[step.tone]}
              </span>
              <span className="min-w-0 flex-1 truncate" title={step.label}>
                {step.label}
              </span>
            </li>
          ))}
        </ol>
      )}
      {working.length > 0 && (
        <section className="flex flex-col gap-1">
          <h3 className="text-meta font-semibold text-subtle">Tasks</h3>
          <ul className="flex flex-col gap-1">
            {working.map((task) => (
              <li
                key={task.id}
                data-testid="companion-activity-task"
                className="flex min-w-0 flex-col text-meta"
              >
                <span className="truncate font-semibold">
                  {task.title}
                  {task.progress !== undefined && (
                    <span className="font-normal text-subtle"> · {task.progress}</span>
                  )}
                </span>
                {task.line !== undefined && (
                  <span
                    className={cn(
                      "truncate text-muted-foreground",
                      task.phase === "needs" && "text-status-needs",
                    )}
                  >
                    {task.line}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
