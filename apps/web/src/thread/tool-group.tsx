import { Bot, ChevronRight, ShieldQuestion } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useNow } from "@/lib/use-now";
import { Expand } from "@/motion";

import { ApprovalSlot, ApprovalSlotsOpen, useNeedsSlot } from "./approval-slots";
import { useAwaitingTools } from "./awaiting-tools";
import { MemoryWriteRow } from "./orchestration-cards";
import { useRetriedCalls } from "./retried-calls";
import type { AnyToolPart } from "./parts";
import { subagentWorks } from "./subagent-calls";
import { ToolCard, type ToolCardProps } from "./tool-cards";
import { EditCounts } from "./file-edit-card";
import {
  runCalls,
  runEdits,
  runState,
  runSummary,
  stepLabel,
  toolInputField,
  turnFoldLabel,
  type RunPart,
  type RunState,
  type TurnSummary,
} from "./tool-group-model";

function Outcomes({
  failed,
  cancelled,
  interrupted,
}: Pick<RunState, "failed" | "cancelled" | "interrupted">) {
  return (
    <>
      {failed > 0 && (
        <span className="shrink-0 text-destructive">
          · {failed === 1 ? "1 failed" : `${failed} failed`}
        </span>
      )}
      {cancelled > 0 && <span className="shrink-0">· {cancelled} cancelled</span>}
      {interrupted > 0 && <span className="shrink-0">· {interrupted} interrupted</span>}
    </>
  );
}

function Folded({
  calls,
  startsOpen,
  testId,
  className,
  lineClassName,
  bodyClassName,
  line,
  children,
}: {
  calls: readonly AnyToolPart[];
  startsOpen: boolean;
  testId: string;
  className?: string;
  lineClassName: string;
  bodyClassName: string;
  line: ReactNode;
  children: ReactNode;
}) {
  const [toggled, setToggled] = useState<boolean>();
  const open = toggled ?? startsOpen;
  const [everOpened, setOpened] = useState(false);
  const opened = everOpened || open;
  const bodyId = useId();
  const needsSlot = useNeedsSlot();
  const hidden = open ? undefined : calls.find((part) => needsSlot(part.toolCallId));

  return (
    <div
      data-testid={testId}
      data-open={open}
      data-tool-call-ids={calls.map((part) => part.toolCallId).join(" ")}
      className={className}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        className={cn(
          "max-w-full items-center text-left text-reading outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          lineClassName,
        )}
        onClick={() => {
          setToggled(!open);
          setOpened(true);
        }}
      >
        {line}
        <ChevronRight
          aria-hidden
          className={cn(
            "size-icon-chip shrink-0 transition-transform duration-(--dur-fast)",
            open && "rotate-90",
          )}
        />
      </button>
      {hidden !== undefined && <ApprovalSlot toolCallId={hidden.toolCallId} />}
      <Expand open={open} id={bodyId}>
        {opened && (
          <ApprovalSlotsOpen open={open}>
            <div className={cn("flex flex-col gap-2", bodyClassName)}>{children}</div>
          </ApprovalSlotsOpen>
        )}
      </Expand>
    </div>
  );
}

/**
 * A run of tool calls folded into one line: what it did once it's finished ("Edited retry.ts, ran 2
 * commands +4 −1"), the step in flight while it isn't. Opening it shows each call's own card, and each
 * memory change among them as a row. Failures stay countable on the closed line, and a run waiting
 * on the user starts open.
 */
export function ToolGroup({
  run,
  ...card
}: { run: readonly RunPart[] } & Omit<ToolCardProps, "part">) {
  const state = runState(run, useAwaitingTools(), useRetriedCalls());
  const { active, waiting } = state;
  const edits = runEdits(run);

  return (
    <Folded
      calls={runCalls(run)}
      startsOpen={state.awaiting}
      testId="tool-group"
      lineClassName={cn(
        "inline-flex gap-1 rounded-sm py-0.5 align-middle hover:text-foreground",
        active || waiting ? "text-foreground" : "text-muted-foreground",
      )}
      bodyClassName="pt-1.5"
      line={
        <>
          {waiting !== undefined && (
            <ShieldQuestion aria-hidden className="size-icon-row shrink-0 text-status-needs-mark" />
          )}
          <span className="truncate">
            {waiting !== undefined
              ? `Waiting for your approval · ${stepLabel(waiting)}`
              : active
                ? `${stepLabel(active)}…`
                : runSummary(run)}
          </span>
          {!active && waiting === undefined && edits.length > 0 && (
            <>
              {" "}
              <EditCounts
                additions={edits.reduce((sum, edit) => sum + edit.additions, 0)}
                deletions={edits.reduce((sum, edit) => sum + edit.deletions, 0)}
              />
            </>
          )}
          <Outcomes {...state} />
        </>
      }
    >
      {run.map((part, i) =>
        part.type === "data-memory-write" ? (
          <MemoryWriteRow key={part.id ?? `memory:${i}`} write={part.data} />
        ) : (
          <ToolCard key={part.toolCallId} part={part} {...card} />
        ),
      )}
    </Folded>
  );
}

/**
 * The subagents a reply started one after another, behind one bar: how many there are and how many
 * still work, or what the only one is for. Opening it lists each one's card under the bar, closed;
 * the card of an only one starts open.
 */
export function SubagentGroup({
  calls,
  ...card
}: { calls: readonly AnyToolPart[] } & Omit<ToolCardProps, "part">) {
  const awaiting = useAwaitingTools();
  const state = runState(calls, awaiting, useRetriedCalls());
  const working = calls.filter(
    (part) =>
      !awaiting.has(part.toolCallId) &&
      subagentWorks(part, card.subagents.get(part.toolCallId) ?? [], card.streamingIds),
  ).length;
  const only = calls.length === 1;
  const purpose = only ? toolInputField(calls[0]!.input, "description") : undefined;

  return (
    <Folded
      calls={calls}
      startsOpen={state.awaiting}
      testId="subagent-group"
      className="min-w-0 rounded-(--radius-md) border border-edge-action bg-card/40"
      lineClassName="flex w-full gap-2 rounded-(--radius-md) px-3 py-1.5"
      bodyClassName="border-t border-border p-2"
      line={
        <>
          {state.waiting !== undefined ? (
            <ShieldQuestion aria-hidden className="size-icon-row shrink-0 text-status-needs-mark" />
          ) : (
            <Bot
              aria-hidden
              className={cn(
                "size-icon-row shrink-0",
                working > 0 ? "text-status-working" : "text-muted-foreground",
              )}
            />
          )}
          <span className="shrink-0 font-medium">
            {only ? "1 subagent" : `${calls.length} subagents`}
          </span>
          <span className="flex min-w-0 flex-1 gap-1 text-muted-foreground">
            {(state.waiting !== undefined || purpose !== undefined) && (
              <span className="truncate">
                {state.waiting !== undefined ? "Waiting for your approval" : purpose}
              </span>
            )}
            <Outcomes {...state} />
          </span>
          {working > 0 && (
            <span className="shrink-0 text-meta text-status-working">
              {only || working === calls.length ? "Running" : `${working} running`}
            </span>
          )}
        </>
      }
    >
      {calls.map((part) => (
        <ToolCard key={part.toolCallId} part={part} {...card} subagentOpen={only} />
      ))}
    </Folded>
  );
}

/**
 * A turn folded to one row: how long it took and what it used. Opening it shows the turn as it
 * happened, under the row; failures stay countable on the closed line, as on `ToolGroup`'s.
 */
export function TurnFoldRow({
  turn,
  open,
  onToggle,
}: {
  turn: TurnSummary;
  open: boolean;
  onToggle: () => void;
}) {
  const running = turn.state === "running";
  const row = useRef<HTMLButtonElement>(null);
  const now = useNow(running, row);
  return (
    <button
      ref={row}
      type="button"
      data-testid="turn-fold"
      data-state={turn.state}
      aria-expanded={open}
      className={cn(
        "flex max-w-full items-center gap-1 self-start rounded-sm py-0.5 text-left text-reading outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        running ? "text-foreground" : "text-muted-foreground",
      )}
      onClick={onToggle}
    >
      <span className="truncate">{turnFoldLabel(turn, now)}</span>
      {turn.failed > 0 && (
        <span className="shrink-0 text-destructive">
          · {turn.failed === 1 ? "1 failed" : `${turn.failed} failed`}
        </span>
      )}
      <ChevronRight
        aria-hidden
        className={cn(
          "size-icon-chip shrink-0 transition-transform duration-(--dur-fast)",
          open && "rotate-90",
        )}
      />
    </button>
  );
}
