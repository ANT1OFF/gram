import type { WorkspaceId } from "@gram/contracts";

import { useAskedQuestions } from "./ask-stack";
import type { MemoryQuestion } from "./memory-model";

/**
 * The questions a workspace's orchestrator itself has open for the person, oldest first. Apart from
 * the cards that draw them: the title bar counts these before the first paint, and loads no card.
 */
export const useOrchestratorQuestions = (
  workspaceId: WorkspaceId | undefined,
): readonly MemoryQuestion[] => useAskedQuestions(workspaceId).questions;
