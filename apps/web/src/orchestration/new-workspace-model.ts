import {
  autonomyOf,
  slotAgent,
  fullOnlyOrchestrator,
  newWorkspaceCharter,
  localSubscriptionDefault,
  type AgentModel,
  type OrchestratorCharter,
  type Project,
  type ProjectId,
  type Settings,
  type WorkspaceId,
  type WorkspaceState,
  recommendedSetupOn,
} from "@gram/contracts";

import type { SaveWorkspaceInput } from "@/api/types";
import { projectNameOf, toggleDraftProject } from "@/settings/workspace-settings-model";

/** The sheet as it is filled in. */
export interface NewWorkspaceDraft {
  /** The name typed; blank names it after the home repository (`workspaceNameFor`). */
  readonly name: string;
  readonly projectIds: readonly ProjectId[];
  readonly homeProjectId: ProjectId | undefined;
  /** "What should it work on?": the orchestrator's first message, when there is one. */
  readonly task: string;
  /**
   * The charter as edited or copied. Absent while untouched, when it is `newWorkspaceCharter` of the
   * app's settings as they are now, which may still be loading.
   */
  readonly charter: OrchestratorCharter | undefined;
  /** The workspace the charter was copied from; absent means it started from the defaults. */
  readonly from: WorkspaceId | undefined;
  /** Where its machine starts, by the embedding app's id; absent is the app's default. */
  readonly environment?: string | undefined;
}

export const emptyNewWorkspace: NewWorkspaceDraft = {
  name: "",
  projectIds: [],
  homeProjectId: undefined,
  task: "",
  charter: undefined,
  from: undefined,
};

/** The charter the draft would create the workspace with. */
export const charterOf = (
  draft: NewWorkspaceDraft,
  starting: OrchestratorCharter,
): OrchestratorCharter => draft.charter ?? starting;

/**
 * Where the autonomy the sheet opens on comes from, so a level nobody picked never reads as one
 * somebody did: `copied` from the workspace the charter was copied from, the `default` every new
 * one starts at (`DEFAULT_CHARTER`), or `undefined` once the user picked another level here.
 */
export const autonomySource = (
  draft: Pick<NewWorkspaceDraft, "charter" | "from">,
  starting: OrchestratorCharter,
  workspaces: readonly Pick<WorkspaceState, "workspace" | "charter">[],
):
  | { readonly kind: "copied"; readonly name: string }
  | { readonly kind: "default" }
  | undefined => {
  const source =
    draft.from === undefined
      ? undefined
      : workspaces.find((state) => state.workspace.id === draft.from);
  const base = source?.charter ?? starting;
  if (autonomyOf(draft.charter ?? starting) !== autonomyOf(base)) return undefined;
  return source === undefined
    ? { kind: "default" }
    : { kind: "copied", name: source.workspace.name };
};

/**
 * The draft with its charter copied from `source`, everything but its repos: the roster with its
 * efforts and notes, the orchestrator's model, autonomy, worker mode and the cap.
 * `undefined` goes back to the starting charter.
 */
export const startFrom = (
  draft: NewWorkspaceDraft,
  source: WorkspaceState | undefined,
): NewWorkspaceDraft =>
  source === undefined
    ? { ...draft, charter: undefined, from: undefined }
    : { ...draft, charter: source.charter, from: source.workspace.id };

/** A repo added or removed; the first one added is home until it is removed. */
export const toggleRepo = (
  draft: NewWorkspaceDraft,
  projectId: ProjectId,
  included: boolean,
): NewWorkspaceDraft => {
  const { projectIds, homeProjectId } = toggleDraftProject(
    { name: "", projectIds: draft.projectIds, homeProjectId: draft.homeProjectId },
    projectId,
    included,
  );
  return { ...draft, projectIds, homeProjectId };
};

/**
 * The name a new workspace gets when none is typed: its home repository's, numbered past any
 * workspace that has it already (`web`, `web 2`).
 */
export const workspaceNameFor = (
  draft: Pick<NewWorkspaceDraft, "homeProjectId">,
  projects: readonly Project[],
  workspaces: readonly WorkspaceState[],
): string => {
  const base =
    draft.homeProjectId === undefined ? "workspace" : projectNameOf(projects, draft.homeProjectId);
  const taken = new Set(workspaces.map(({ workspace }) => workspace.name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n += 1;
  return `${base} ${n}`;
};

/** What `workspace.save` is sent to create the workspace, or why it can't be yet. */
export const createInput = (
  draft: NewWorkspaceDraft,
  starting: OrchestratorCharter,
  projects: readonly Project[],
  workspaces: readonly WorkspaceState[],
):
  | { readonly input: SaveWorkspaceInput }
  | { readonly error: string; readonly field: "repositories" | "name" } => {
  const [first, ...rest] = draft.projectIds;
  if (first === undefined) return { error: "Pick at least one repository.", field: "repositories" };
  const homeProjectId =
    draft.homeProjectId !== undefined && draft.projectIds.includes(draft.homeProjectId)
      ? draft.homeProjectId
      : first;
  const typed = draft.name.trim();
  if (
    typed !== "" &&
    workspaces.some(({ workspace }) => workspace.name.trim().toLowerCase() === typed.toLowerCase())
  ) {
    return {
      error: `${typed} is taken. Pick another name.`,
      field: "name",
    };
  }
  return {
    input: {
      name: typed === "" ? workspaceNameFor({ homeProjectId }, projects, workspaces) : typed,
      projectIds: [first, ...rest],
      homeProjectId,
      charter: charterOf(draft, starting),
      ...(draft.environment === undefined ? {} : { environment: draft.environment }),
    },
  };
};

/** The orchestrator's first message, trimmed; `undefined` when the field was left empty. */
export const firstMessageOf = (draft: Pick<NewWorkspaceDraft, "task">): string | undefined => {
  const text = draft.task.trim();
  return text === "" ? undefined : text;
};

export const workspaceChatDefault = (settings: Settings | undefined) => {
  const saved = settings?.agents.defaultModel;
  return fullOnlyOrchestrator(slotAgent(saved)) ? undefined : saved;
};

/** Honor a saved agent/model; otherwise use a discovered local CLI default, without a gateway. */
export const subscriptionWorkspaceCharter = (
  settings: Settings | undefined,
  claude: readonly AgentModel[] | undefined,
  codex: readonly AgentModel[] | undefined,
): OrchestratorCharter => {
  if (settings !== undefined && recommendedSetupOn(settings)) {
    return newWorkspaceCharter({
      workerModels: settings.agents.workerModels ?? [],
      recommended: true,
    });
  }
  const selected = workspaceChatDefault(settings) ?? localSubscriptionDefault(claude, codex);
  const { orchestratorModel: _default, ...starting } = newWorkspaceCharter({
    workerModels: settings?.agents.workerModels ?? [],
  });
  return {
    ...starting,
    ...(selected === undefined ? {} : { orchestratorModel: selected }),
  };
};
