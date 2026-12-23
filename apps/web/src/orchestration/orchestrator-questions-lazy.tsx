import type { ThreadId, WorkspaceId } from "@gram/contracts";

import { LoadedPart } from "@/components/loaded-part";
import { lazyPart } from "@/lib/lazy-part";

import { useOrchestratorQuestions } from "./use-orchestrator-questions";

export const questionCards = lazyPart(() => import("./orchestrator-questions"));

/**
 * `OrchestratorQuestions`, loaded once the orchestrator has a question open: most never do. When it
 * can't load, its place says that a question waits, as nobody would know of it otherwise.
 */
export function LazyOrchestratorQuestions({
  workspaceId,
  threadId,
}: {
  workspaceId: WorkspaceId | undefined;
  threadId: ThreadId;
}) {
  if (useOrchestratorQuestions(workspaceId).length === 0) return null;
  return (
    <LoadedPart
      part={questionCards}
      unloaded="The orchestrator has a question for you, but it couldn't load."
      testId="orchestrator-question-unloaded"
    >
      {({ OrchestratorQuestions }) => (
        <OrchestratorQuestions workspaceId={workspaceId} threadId={threadId} />
      )}
    </LoadedPart>
  );
}
