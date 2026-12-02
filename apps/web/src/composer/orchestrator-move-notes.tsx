import type { ModelRef, TaskModelSelection } from "@gram/contracts";
import { TriangleAlert } from "lucide-react";

import { agentLabel } from "@/agents/agent-display";

/**
 * New task's lines on what becomes of the workspace's orchestrator as the task starts: it moves to
 * another model or starts fresh on it, and any note the preflight carries about that.
 */
export function OrchestratorMoveNotes({
  model,
  selection,
  nameOf,
}: {
  model: ModelRef | undefined;
  selection: TaskModelSelection | undefined;
  nameOf: (ref: ModelRef) => string;
}) {
  return (
    <>
      {model !== undefined && selection?.orchestratorFrom !== undefined && (
        <p data-testid="task-orchestrator-line" className="text-meta text-muted-foreground">
          {selection.orchestratorFresh === true
            ? `The orchestrator starts fresh on ${agentLabel(model.agent)} · ${nameOf(model)} as this task starts. It saves to memory first; its conversation stays above a divider, and ${nameOf(selection.orchestratorFrom)}'s tool output and cache are left behind.`
            : `The orchestrator moves from ${agentLabel(selection.orchestratorFrom.agent)} · ${nameOf(selection.orchestratorFrom)} to ${agentLabel(model.agent)} · ${nameOf(model)} as the task starts.`}
        </p>
      )}
      {selection?.orchestratorNote !== undefined && (
        <p
          role="status"
          data-testid="task-orchestrator-note"
          className="flex items-start gap-1.5 text-meta text-warning"
        >
          <TriangleAlert aria-hidden className="mt-px size-icon-row shrink-0" />
          <span>{selection.orchestratorNote}</span>
        </p>
      )}
    </>
  );
}
