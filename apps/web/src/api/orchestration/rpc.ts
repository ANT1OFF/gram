import { iterate, run, untilGone, type RpcContext } from "../rpc-client";
import { onItsMachine } from "../workspace-machine";
import type { OrchestrationApi } from "./types";

const workspaceOf = (target: object): string | undefined =>
  "workspaceId" in target && typeof target.workspaceId === "string"
    ? target.workspaceId
    : undefined;

/** `OrchestrationApi` over the RPC client; the ledger feed ends for good once its workspace goes. */
export const orchestrationRpc = ({ client, connection }: RpcContext): OrchestrationApi => ({
  listWorkspaces: () => run(client["workspace.list"](undefined)),
  saveWorkspace: ({ id, name, projectIds, homeProjectId, charter, environment }) =>
    run(
      client["workspace.save"]({
        ...(id === undefined ? {} : { id }),
        name,
        projectIds,
        homeProjectId,
        ...(charter === undefined ? {} : { charter }),
        ...(environment === undefined ? {} : { environment }),
      }),
    ),
  removeWorkspace: (workspaceId) => run(client["workspace.remove"]({ workspaceId })),
  openOrchestrator: (target) =>
    onItsMachine(workspaceOf(target), () => run(client["orchestrator.open"](target))),
  startTask: (input) =>
    onItsMachine(workspaceOf(input.target), () => run(client["workspace.startTask"](input))),
  taskPreflight: (input) => run(client["workspace.taskPreflight"](input)),
  setOrchestratorCharter: (workspaceId, charter) =>
    run(client["orchestrator.setCharter"]({ workspaceId, charter })),
  workerPackingAllowance: (workspaceId) =>
    run(client["orchestrator.workerPacking"]({ workspaceId })),
  setOrchestratorPaused: (workspaceId, paused) =>
    run(client["orchestrator.setPaused"]({ workspaceId, paused })),
  orchestratorLedger: (workspaceId) => run(client["orchestrator.ledger"]({ workspaceId })),
  answerWorkerQuestion: (input) => run(client["workerQuestion.answer"](input)),
  dismissWorkerQuestion: (input) => run(client["workerQuestion.dismiss"](input)),
  watchLedger: (workspaceId, signal) =>
    untilGone(
      (s) => iterate(client["orchestrator.watchLedger"]({ workspaceId }), s),
      connection,
      signal,
    ),
  featureCards: (workspaceId) => run(client["orchestrator.featureCards"]({ workspaceId })),
  featureSummary: (workspaceId, feature) =>
    run(client["orchestrator.featureSummary"]({ workspaceId, feature })),
  watchFeatureCards: (workspaceId, signal) =>
    untilGone(
      (s) => iterate(client["orchestrator.watchFeatureCards"]({ workspaceId }), s),
      connection,
      signal,
    ),
  setOrchestratorStage: (workspaceId, { feature, group, stage, plan, note }) =>
    run(
      client["orchestrator.setStage"]({
        workspaceId,
        stage,
        ...(feature === undefined ? {} : { feature }),
        ...(group === undefined ? {} : { group }),
        ...(plan === undefined ? {} : { plan: [...plan] }),
        ...(note === undefined ? {} : { note }),
      }),
    ),
  setOrchestratorGroup: (workspaceId, feature, group) =>
    run(
      client["orchestrator.setGroup"]({
        workspaceId,
        feature,
        ...(group === undefined ? {} : { group }),
      }),
    ),
  archiveFeature: (workspaceId, feature) =>
    run(client["orchestrator.archiveFeature"]({ workspaceId, feature })),
  setFeaturePaused: (workspaceId, feature, paused) =>
    run(client["orchestrator.setFeaturePaused"]({ workspaceId, feature, paused })),
  renameFeature: (workspaceId, feature, to) =>
    run(client["orchestrator.renameFeature"]({ workspaceId, feature, to })),
  switchOrchestrator: (workspaceId, model, options) =>
    run(
      client["orchestrator.switch"]({
        workspaceId,
        model,
        ...(options?.note === undefined ? {} : { note: options.note }),
      }),
    ),
  retryOrchestratorSwitch: (workspaceId) =>
    run(client["orchestrator.retrySwitch"]({ workspaceId })),
  cancelOrchestratorSwitch: (workspaceId) =>
    run(client["orchestrator.cancelSwitch"]({ workspaceId })),
  orchestratorHandoff: (workspaceId, options) =>
    run(
      client["orchestrator.handoff"]({
        workspaceId,
        ...(options?.checkpoint === undefined ? {} : { checkpoint: options.checkpoint }),
        ...(options?.model === undefined ? {} : { model: options.model }),
      }),
    ).then(() => undefined),
  threadDetach: (threadId) => run(client["thread.detach"]({ threadId })),
  threadJoinWorkspace: (input) => run(client["thread.joinWorkspace"](input)),
  threadJoinTargets: (threadId) => run(client["thread.joinTargets"]({ threadId })),
  releaseHeldBrief: (workspaceId, id) =>
    run(client["orchestrator.releaseHeldBrief"]({ workspaceId, id })),
  finishedWorkers: (workspaceId) => run(client["orchestrator.finishedWorkers"]({ workspaceId })),
  finishedWorkersPage: (workspaceId, after) =>
    run(
      client["orchestrator.finishedWorkersPage"](
        after === undefined ? { workspaceId } : { workspaceId, after },
      ),
    ),
  finishedWorker: (threadId) => run(client["orchestrator.finishedWorker"]({ threadId })),
});
