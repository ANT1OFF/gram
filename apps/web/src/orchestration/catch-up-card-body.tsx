import { catchUpDue, type OrchestratorLedger, type Thread, type ThreadId } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { History, X } from "lucide-react";
import { useCallback, useState } from "react";

import { useApi } from "@/api/context";
import { ExpandPresence, Shimmer, Swap } from "@/motion";

import { reportLine } from "./board-model";
import { repeatsReport } from "./catch-up-model";
import { useOrchestratorLedgerSelect } from "./use-orchestration";
import { workerEntryOf } from "./workers-model";

const REPORT_MAX = 220;

interface Opened {
  readonly threadId: ThreadId;
  readonly reportAt: number | undefined;
  readonly summary: string | undefined;
  readonly due: boolean;
}

export function CatchUpCardBody({ thread }: { thread: Thread }) {
  const api = useApi();
  const selectEntry = useCallback(
    (ledger: OrchestratorLedger) => workerEntryOf(ledger.features, thread.id),
    [thread.id],
  );
  const { data: entry } = useOrchestratorLedgerSelect(thread.workspaceId, selectEntry);
  const [opened, setOpened] = useState<Opened>();
  const [dismissed, setDismissed] = useState<ThreadId>();
  if (entry !== undefined && opened?.threadId !== thread.id) {
    const report = entry.lastReport;
    setOpened({
      threadId: thread.id,
      reportAt: report?.at,
      summary: report?.summary,
      due: catchUpDue(report?.at, thread.lastViewedAt),
    });
  }
  const due = opened?.threadId === thread.id && opened.due;
  const { data: helper, isPending } = useQuery({
    queryKey: ["thread", thread.id, "catchUp", opened?.reportAt],
    queryFn: () => api.threadCatchUp(thread.id),
    enabled: due,
    staleTime: Infinity,
    retry: false,
  });
  const text =
    helper?.text ??
    (opened?.summary === undefined ? undefined : reportLine(opened.summary, REPORT_MAX));
  const fresh = text !== undefined && !repeatsReport(text, opened?.summary);
  const show = due && dismissed !== thread.id && (isPending || fresh);
  return (
    <ExpandPresence open={show}>
      <div
        data-testid="worker-catch-up"
        data-source={isPending ? "pending" : helper == null ? "report" : "helper"}
        className="flex items-start gap-2 border-b border-edge bg-card/40 px-4 py-2 text-reading"
      >
        <History aria-hidden className="mt-0.5 size-icon-row shrink-0 text-muted-foreground" />
        <p className="line-clamp-2 min-w-0 flex-1" title={isPending ? undefined : text}>
          <span className="mr-1.5 text-meta text-muted-foreground">Since you looked</span>
          <Swap swapKey={isPending ? "pending" : "text"} className="inline">
            {isPending ? <Shimmer className="text-muted-foreground">Catching up</Shimmer> : text}
          </Swap>
        </p>
        <button
          type="button"
          aria-label="Dismiss"
          className="shrink-0 rounded-sm p-0.5 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setDismissed(thread.id)}
        >
          <X aria-hidden className="size-icon-row" />
        </button>
      </div>
    </ExpandPresence>
  );
}
