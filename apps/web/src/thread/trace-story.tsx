import { CircleCheck, CircleX, RotateCcw, ShieldQuestion, Workflow, Wrench } from "lucide-react";

import { cn } from "@/lib/utils";

import { formatElapsed } from "./subagent-strip-model";
import type { Trace } from "./trace-model";

/** How the turn stands, in one line. */
export function Told({ trace, running }: { trace: Trace; running: boolean }) {
  const steps = trace.steps.filter((step) => step.kind === "tool" || step.kind === "worker").length;
  const waits = trace.steps.some((step) => step.kind === "wait" && step.tone === "running");
  return (
    <p
      data-testid="trace-told"
      className="shrink-0 px-4 pt-3 pb-1 text-muted-foreground tabular-nums"
    >
      {steps} {steps === 1 ? "step" : "steps"} in {formatElapsed(trace.totals.wallMs)}
      {trace.failed > 0 && <span className="text-destructive"> · {trace.failed} failed</span>}
      {waits ? " · then it stopped to ask you" : running ? " so far" : ""}
    </p>
  );
}

/** What the agent did, step by step, without the model's own time. */
export function Story({
  trace,
  selected,
  onSelect,
}: {
  trace: Trace;
  selected: string | undefined;
  onSelect: (id: string) => void;
}) {
  return (
    <ol data-testid="trace-steps" className="min-h-0 min-w-0 flex-1 overflow-y-auto px-2 py-1">
      {trace.steps
        .filter((step) => step.kind !== "model")
        .map((step) => {
          const waits = step.kind === "wait" && step.tone === "running";
          const Icon = waits
            ? ShieldQuestion
            : step.tone === "failed"
              ? CircleX
              : step.tone === "retried"
                ? RotateCcw
                : step.tone === "running" || step.tone === "stopped"
                  ? step.kind === "worker"
                    ? Workflow
                    : Wrench
                  : CircleCheck;
          return (
            <li key={step.id}>
              <button
                type="button"
                data-testid="trace-step"
                data-kind={step.kind}
                data-tone={step.tone}
                data-depth={step.depth}
                aria-pressed={selected === step.id}
                onClick={() => onSelect(step.id)}
                className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:bg-accent aria-pressed:bg-accent phone:min-h-11"
              >
                <span
                  className="flex min-w-0 flex-1 items-center gap-2.5"
                  style={{ paddingLeft: `${step.depth * 1.5}rem` }}
                >
                  <Icon
                    aria-hidden
                    className={cn(
                      "size-4 shrink-0",
                      waits
                        ? "text-status-needs"
                        : step.tone === "failed"
                          ? "text-destructive"
                          : "text-muted-foreground",
                      step.tone === "running" && !waits && "motion-safe:animate-pulse",
                    )}
                  />
                  <span className="truncate text-body text-foreground">{step.label}</span>
                </span>
                {waits ? (
                  <span data-testid="trace-step-waits" className="shrink-0 text-status-needs">
                    Waiting for you
                  </span>
                ) : (
                  <span className="shrink-0 text-muted-foreground tabular-nums">{step.took}</span>
                )}
              </button>
            </li>
          );
        })}
    </ol>
  );
}
