import type { FinishedWorkerDetail, ThreadId } from "@gram/contracts";
import { GitPullRequest } from "lucide-react";

import { AgentIcon, agentLabel } from "@/agents/agent-display";
import { formatStamp, agoText } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { Swap } from "@/motion";
import { OutboundLink } from "@/panels/outbound-link";
import { prTargetOf } from "@/panels/pr-identity";
import { threadStatusOf } from "@/sidebar/status";
import { useThreadsStore } from "@/stores/threads";

import { useBesideStore } from "./beside-store";
import { shownPrNumbers, useWorkerPrChips, WorkerPrChips } from "./overview-pr-chips";
import { nowBesidePrs } from "./rail-model";
import { StatusDot } from "./status-dot";
import { STATUS_WORDS } from "./status-words";
import { reviewStage, useLooksGood } from "./work-review";
import { finishedRow } from "./workers-model";
import type { PanelRow } from "./workers-panel-model";

const NO_PRS: readonly never[] = [];
const STAGE_WORDS = { review: "To review", ship: "Ready to ship" } as const;

const openPrTool = () => useBesideStore.getState().setTab("pr");

/** Under the open worker's name: its status, pull requests, agent and age. */
export function StateLine({ worker, row }: { worker: ThreadId; row: PanelRow | undefined }) {
  const summary = useThreadsStore((s) => s.byId[worker]);
  const detail = useThreadsStore((s) => s.statusDetail[worker]);
  const chips = useWorkerPrChips(worker, NO_PRS);
  const approved = useLooksGood();
  const now = useNow(true, undefined, 60_000);
  if (summary === undefined) return null;
  const display = threadStatusOf(summary, detail);
  const agent = summary.thread.model?.agent;
  const quietSince = display.working ? undefined : summary.thread.lastActivityAt;
  const stage = reviewStage(summary, approved);
  const status =
    stage !== undefined && !display.working
      ? STAGE_WORDS[stage]
      : row === undefined || display.working
        ? display.label
        : row.status;
  const tabPr = prTargetOf(summary.git, summary.thread.boundPr)?.number;
  return (
    <div
      data-testid="beside-state"
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-1 text-meta text-muted-foreground"
    >
      {row === undefined || display.working ? (
        <Swap swapKey={display.label}>
          <display.icon
            aria-hidden
            data-working={display.working}
            className={cn("size-icon-row shrink-0", display.tone)}
          />
        </Swap>
      ) : (
        <StatusDot state={row.dot} className="-mr-0.5 shrink-0" />
      )}
      <WorkerPrChips
        threadId={worker}
        cardPrs={NO_PRS}
        chips={chips}
        dense
        foldMerged
        className="flex shrink-0 items-center"
        onOpenOwn={openPrTool}
        numberless={tabPr}
      />
      <span data-testid="beside-status" className="min-w-0 truncate" title={status}>
        {nowBesidePrs(status, shownPrNumbers(chips, true))}
      </span>
      <AgentAge agent={agent} at={quietSince} now={now} />
    </div>
  );
}

function AgentAge({
  agent,
  at,
  now,
  stamp = false,
}: {
  agent: string | undefined;
  at: number | undefined;
  now: number;
  stamp?: boolean;
}) {
  if (agent === undefined && at === undefined) return null;
  return (
    <span
      data-testid="beside-agent-age"
      title={agent === undefined ? undefined : agentLabel(agent)}
      className="flex shrink-0 items-center gap-1 whitespace-nowrap"
    >
      {agent !== undefined && (
        <>
          <AgentIcon agent={agent} className="size-icon-chip" />
          <span className="sr-only">{agentLabel(agent)}</span>
        </>
      )}
      {at !== undefined && `active ${stamp ? formatStamp(at, now) : agoText(at, now)}`}
    </span>
  );
}

/** The same line for a finished worker, from what was kept of it. */
export function RecordLine({ detail }: { detail: FinishedWorkerDetail | undefined }) {
  const now = useNow(true, undefined, 60_000);
  if (detail === undefined) return <div className="h-lh text-meta" />;
  const row = finishedRow(detail.worker, now);
  const merged = row.glyph === "merged";
  return (
    <div
      data-testid="beside-state"
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-1 text-meta text-muted-foreground"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <StatusDot state={merged ? "merged" : "archived"} />
        <span className="truncate">
          {merged ? STATUS_WORDS.merged : "Cleaned up"} {formatStamp(detail.worker.closedAt, now)}
        </span>
      </span>
      {detail.worker.prs.map((pr) => (
        <OutboundLink
          key={`${pr.repo}#${pr.number}`}
          href={pr.url}
          className="inline-flex h-5 items-center gap-1 rounded-full border border-edge px-1.5 tabular-nums hover:text-foreground"
        >
          <GitPullRequest aria-hidden className="size-icon-chip" />
          {pr.number}
        </OutboundLink>
      ))}
      <AgentAge agent={detail.worker.agent} at={detail.worker.closedAt} now={now} stamp />
    </div>
  );
}
