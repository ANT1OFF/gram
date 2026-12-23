import type { ThreadId, WorkspaceId } from "@gram/contracts";

import { lazyPart } from "@/lib/lazy-part";

import { useOrchestratorQuestions } from "./use-orchestrator-questions";

const questionCards = lazyPart(() => import("./orchestrator-questions"));

/** `OrchestratorQuestions`, loaded once the orchestrator has a question open: most never do. */
export function LazyOrchestratorQuestions({
  workspaceId,
  threadId,
}: {
  workspaceId: WorkspaceId | undefined;
  threadId: ThreadId;
}) {
  const asked = useOrchestratorQuestions(workspaceId).length > 0;
  const cards = questionCards.useModule(asked);
  if (!asked || cards === undefined) return null;
  return <cards.OrchestratorQuestions workspaceId={workspaceId} threadId={threadId} />;
}
