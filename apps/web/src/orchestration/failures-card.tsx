import type { WorkspaceId } from "@gram/contracts";
import { useMemo } from "react";

import { lazyPart } from "@/lib/lazy-part";
import { useThreadsStore } from "@/stores/threads";

import { hiddenIds, useAskStackStore } from "./ask-stack-store";
import { useSetAside } from "./inbox-set-aside";
import { standingFailures, type FailureItem } from "./needs-you-model";
import { useOrchestratorLedger } from "./use-orchestration";

const body = lazyPart(() => import("./failures-card-body"));

function useFailures(workspaceId: WorkspaceId): readonly FailureItem[] {
  const ledger = useOrchestratorLedger(workspaceId).data;
  const byId = useThreadsStore((s) => s.byId);
  const held = useAskStackStore((s) => s.held);
  const sent = useAskStackStore((s) => s.sent);
  const setAside = useSetAside();
  return useMemo(
    () => standingFailures(ledger, byId, new Set([...hiddenIds({ held, sent }), ...setAside])),
    [ledger, byId, held, sent, setAside],
  );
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
