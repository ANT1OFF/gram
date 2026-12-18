import type { OrchestratorLedger, WorkspaceId } from "@gram/contracts";
import { useMemo } from "react";

import { lazyPart } from "@/lib/lazy-part";
import { useThreadsStore } from "@/stores/threads";
import { useSame } from "@/stores/use-same";

import { hiddenIds, useAskStackStore } from "./ask-stack-store";
import { useSetAside } from "./inbox-set-aside";
import { standingFailures, type FailureItem } from "./needs-you-model";
import { useOrchestratorLedgerSelect } from "./use-orchestration";

const body = lazyPart(() => import("./failures-card-body"));

const selectFailureSlice = (ledger: OrchestratorLedger): OrchestratorLedger => ({
  ...ledger,
  features: ledger.features.map((feature) => ({
    ...feature,
    workers: feature.workers.map((worker) => ({
      ...worker,
      pendingRequests: [],
      waits: [],
    })),
  })),
  questions: [],
});

function useFailures(workspaceId: WorkspaceId): readonly FailureItem[] {
  const ledger = useOrchestratorLedgerSelect(workspaceId, selectFailureSlice).data;
  const held = useAskStackStore((s) => s.held);
  const sent = useAskStackStore((s) => s.sent);
  const setAside = useSetAside();
  const hidden = useMemo(
    () => new Set([...hiddenIds({ held, sent }), ...setAside]),
    [held, sent, setAside],
  );
  return useThreadsStore(useSame((s) => standingFailures(ledger, s.byId, hidden)));
}

/** The workspace's unresolved failures, above everything going well; nothing when there are none. */
export function FailuresCard({
  workspaceId,
  className,
}: {
  workspaceId: WorkspaceId;
  className?: string;
}) {
  const failures = useFailures(workspaceId);
  const mod = body.useModule(failures.length > 0);
  if (failures.length === 0 || mod === undefined) return null;
  return <mod.FailuresCardBody failures={failures} className={className} />;
}
