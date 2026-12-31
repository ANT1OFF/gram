import {
  DEFAULT_CHARTER,
  slotAgent,
  fullOnlyOrchestrator,
  NEW_WORKSPACE_CHOICES,
  type Autonomy,
  type ModelRef,
  type OrchestratorCharter,
  type Settings,
  type WorkerModel,
  recommendedSetupOn,
  RECOMMENDED_ROSTER,
  type ModelSlot,
} from "@gram/contracts";

const withDefaultWorker = (
  roster: readonly WorkerModel[],
  { agent, model }: ModelRef,
): readonly WorkerModel[] => {
  const same = roster.find(
    (each) => "model" in each && each.agent === agent && each.model === model,
  );
  return [
    { ...(same ?? { agent, model }), default: true },
    ...roster
      .filter((each) => each !== same)
      .map(({ default: _was, ...each }): WorkerModel => each),
  ];
};

/**
 * Preserve saved choices; an unset orchestrator is resolved by local discovery at preview/start.
 * With the recommended setup on, a new workspace's orchestrator follows Lead and, with no roster
 * saved, its roster is each tier (`RECOMMENDED_ROSTER`). `worker` becomes that roster's default.
 */
export const subscriptionTaskCharter = (
  agents: Settings["agents"],
  autonomy?: Autonomy,
  selected?: ModelRef,
  worker?: ModelRef,
): OrchestratorCharter => {
  const recommended = recommendedSetupOn({ agents });
  const model: ModelSlot | undefined =
    selected ??
    (recommended
      ? { tier: "lead" }
      : fullOnlyOrchestrator(slotAgent(agents.defaultModel))
        ? undefined
        : agents.defaultModel);
  const saved =
    recommended && (agents.workerModels ?? []).length === 0
      ? RECOMMENDED_ROSTER
      : agents.workerModels;
  const roster = worker === undefined ? saved : withDefaultWorker(saved ?? [], worker);
  return {
    ...DEFAULT_CHARTER,
    workerMode: "auto",
    ...(autonomy === undefined ? {} : { autonomy }),
    ...(model === undefined ? {} : { orchestratorModel: model }),
    ...(roster === undefined || roster.length === 0 ? {} : { workerModels: roster }),
    ...NEW_WORKSPACE_CHOICES,
  };
};
