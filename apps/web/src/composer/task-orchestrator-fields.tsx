import type { Autonomy } from "@gram/contracts";
import { orchestratorsAt } from "@/orchestration/admitted";

import { AgentFields, type AgentChoice } from "./agent-fields";

/**
 * The orchestrator's agent and model on New task, as a direct task has the worker's: the composer's
 * own chips, held to the agents that may orchestrate. Its own module, so the form's first paint
 * doesn't carry the model pickers.
 */
export default function TaskOrchestratorFields({
  autonomy,
  value,
  onChange,
}: {
  autonomy: Autonomy | undefined;
  value: AgentChoice;
  onChange: (choice: AgentChoice) => void;
}) {
  const admitted = orchestratorsAt(autonomy);
  return <AgentFields ghost value={value} allowed={admitted} onChange={onChange} />;
}
