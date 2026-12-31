import {
  autonomyOf,
  type OrchestratorCharter,
  type Project,
  type ProjectId,
  type WorkspaceState,
} from "@gram/contracts";
import {
  CalendarClock,
  Cpu,
  GitMerge,
  MoonStar,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  SquareTerminal,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { lazy, useId, useState, type ComponentType } from "react";
import { flushSync } from "react-dom";

import { ModelsAllowedBy } from "@/composer/models";
import { oneOf } from "@/lib/one-of";
import { cn } from "@/lib/utils";
import { EnvironmentField } from "@/orchestration/environment-field";
import { SwitchOrchestratorAction } from "@/orchestration/switch-orchestrator";
import { ProjectScriptsEditor, ScriptsFileNote } from "@/scripts/project-scripts-editor";
import { useThreadsStore } from "@/stores/threads";

import { AutonomyField } from "./autonomy-field";
import { inputCls, NumberField, SettingRow } from "./fields";
import { IdleCompactField } from "./idle-compact-field";
import { MergeReviewPolicyField } from "./merge-review-policy-field";
import { OtherWorkerModelsField } from "./other-worker-models-field";
import { PauseAtLimitField } from "./pause-at-limit-field";
import { RosterEditor } from "./roster-editor";
import { RouteAtLimitField } from "./route-at-limit-field";
import { RoutinesSection } from "./routines-section";
import { DraftActions, SaveHint } from "./save-hint";
import { SendWorkField } from "./send-work-field";
import { SettingsGroup } from "./settings-group";
import { WatchDefaultBranchField } from "./watch-default-branch-field";
import { WorkerBriefFooterField } from "./worker-brief-footer-field";
import { WorkerModeField } from "./worker-mode-field";
import { WorkerPackingField } from "./worker-packing-field";
import type { useWorkspaceChanges } from "./workspace-actions";
import { WorkspaceReposField } from "./workspace-repos-field";
import {
  autonomyLevel,
  draftOfWorkspace,
  projectNameOf,
  validateWorkspaceDraft,
  withAutonomy,
  withoutWorkspaceRepo,
  withWorkerCap,
  withWorkerMode,
  withWorkspaceRepo,
  workerModeLabel,
  WORKERS_AT_ONCE,
} from "./workspace-settings-model";

export type WorkspaceChanges = ReturnType<typeof useWorkspaceChanges>;

export interface SectionProps {
  readonly state: WorkspaceState;
  readonly projects: readonly Project[];
  readonly changes: WorkspaceChanges;
  /** Leaves out the group's own sentence, where its name is already chosen from a list. */
  readonly brief: boolean;
}

export interface WorkspaceSection {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly View: ComponentType<SectionProps>;
  /** Folded under More options on the page. */
  readonly more?: boolean;
}

const ownModel = (model: OrchestratorCharter["orchestratorModel"]) =>
  model === undefined || "tier" in model ? undefined : model;

function General({ state, projects, changes, brief }: SectionProps) {
  const { workspace } = state;
  const homeId = useId();
  const [error, setError] = useState<string>();
  const [registering, setRegistering] = useState(false);
  const nameOf = (id: ProjectId) => projectNameOf(projects, id);

  const toggle = (projectId: ProjectId, included: boolean) => {
    setError(undefined);
    if (included) {
      void changes.saveWorkspace(
        withWorkspaceRepo(workspace, projectId),
        `Added ${nameOf(projectId)}`,
        setError,
      );
      return;
    }
    const result = withoutWorkspaceRepo(workspace, projectId);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    void changes.saveWorkspace(
      result.input,
      `Removed ${nameOf(projectId)} from ${workspace.name}`,
      setError,
    );
  };

  return (
    <SettingsGroup
      label="General"
      description={brief ? undefined : "The workspace's name and the repositories it covers."}
      keywords={["name", "repositories", "home repository", "basics"]}
      testId="workspace-basics"
    >
      <NameField state={state} changes={changes} />
      <WorkspaceReposField
        workspace={workspace}
        projects={projects}
        busy={changes.busy}
        error={error}
        onToggle={toggle}
        registering={registering}
        onRegisteringChange={setRegistering}
        onAdded={(project) =>
          changes.saveWorkspace(
            withWorkspaceRepo(workspace, project.id),
            `Added ${project.name}`,
            setError,
          )
        }
      />
      {workspace.projectIds.length > 1 && (
        <SettingRow
          label="Home repository"
          description="Where the orchestrator's own session runs."
          htmlFor={homeId}
        >
          <select
            id={homeId}
            data-testid="workspace-home"
            className={cn(inputCls, "w-64 max-w-full")}
            value={workspace.homeProjectId}
            disabled={changes.busy || registering}
            onChange={(event) => {
              const homeProjectId = oneOf(workspace.projectIds, event.target.value);
              if (homeProjectId === undefined) return;
              const result = validateWorkspaceDraft(
                { ...draftOfWorkspace(workspace), homeProjectId },
                workspace.id,
              );
              if ("error" in result) return setError(result.error);
              void changes.saveWorkspace(
                result.input,
                `${nameOf(homeProjectId)} is now home`,
                setError,
              );
            }}
          >
            {workspace.projectIds.map((projectId) => (
              <option key={projectId} value={projectId}>
                {nameOf(projectId)}
              </option>
            ))}
          </select>
        </SettingRow>
      )}
      <EnvironmentField
        testId="workspace-environment"
        description="What its machine has and may reach, from its next start."
        value={workspace.environment}
        disabled={changes.busy}
        onChange={(environment) => {
          const result = validateWorkspaceDraft(draftOfWorkspace(workspace), workspace.id);
          if ("error" in result) return setError(result.error);
          void changes.saveWorkspace(
            { ...result.input, environment: environment ?? null },
            "Environment changed",
            setError,
          );
        }}
      />
    </SettingsGroup>
  );
}

function NameField({ state, changes }: { state: WorkspaceState; changes: WorkspaceChanges }) {
  const { workspace } = state;
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const hintId = useId();
  const dirty = draft !== undefined && draft !== workspace.name;
  const commit = () => {
    if (draft === undefined) return;
    const result = validateWorkspaceDraft(
      { ...draftOfWorkspace(workspace), name: draft },
      workspace.id,
    );
    if ("error" in result) {
      setError(result.error);
      return;
    }
    setDraft(undefined);
    setError(undefined);
    if (result.input.name !== workspace.name) {
      void changes.saveWorkspace(result.input, `Renamed to ${result.input.name}`, setError);
    }
  };
  const cancel = () => {
    setDraft(undefined);
    setError(undefined);
  };
  return (
    <SettingRow
      label="Name"
      description="Shown in the sidebar and the title bar."
      htmlFor={id}
      error={error}
      hint={dirty ? <SaveHint id={hintId} /> : undefined}
    >
      <span className="flex w-80 max-w-full items-center gap-2">
        <input
          id={id}
          className={inputCls}
          value={draft ?? workspace.name}
          spellCheck={false}
          autoComplete="off"
          disabled={changes.busy}
          aria-describedby={dirty ? hintId : undefined}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) flushSync(commit);
            if (event.key === "Escape") cancel();
          }}
        />
        {dirty && <DraftActions label="Name" onSave={commit} onCancel={cancel} />}
      </span>
    </SettingRow>
  );
}

function Permissions({ state, changes, brief }: SectionProps) {
  const charter = changes.charter ?? state.charter;
  const [refusal, setRefusal] = useState<{
    charter: OrchestratorCharter;
    message: string;
  }>();
  const autonomyError = refusal?.charter === charter ? refusal.message : undefined;
  return (
    <SettingsGroup
      label="Permissions"
      description={brief ? undefined : "What agents may do without asking you."}
      keywords={["autonomy", "worker mode", "permission"]}
    >
      <AutonomyField
        value={autonomyOf(charter)}
        disabled={changes.busy}
        error={autonomyError}
        onChange={(autonomy) => {
          setRefusal(undefined);
          void changes.saveCharter(
            withAutonomy(charter, autonomy),
            `Pushes and merges set to ${autonomyLevel(autonomy).label}`,
            (message) => setRefusal({ charter, message }),
          );
        }}
      />
      <WorkerModeField
        value={charter.workerMode}
        disabled={changes.busy}
        onChange={(mode) => {
          const next = withWorkerMode(charter, mode);
          void changes.saveCharter(next, `Worker mode set to ${workerModeLabel(next.workerMode)}`);
        }}
      />
    </SettingsGroup>
  );
}

function Workers({ state, changes, brief }: SectionProps) {
  const charter = changes.charter ?? state.charter;
  return (
    <SettingsGroup
      label="Workers"
      description={brief ? undefined : "How many run at once, and where."}
      keywords={["workers at once", "usage limit", "machine"]}
    >
      <NumberField
        label={WORKERS_AT_ONCE.label}
        description={WORKERS_AT_ONCE.description}
        value={charter.maxConcurrentWorkers}
        min={WORKERS_AT_ONCE.min}
        step={WORKERS_AT_ONCE.step}
        disabled={changes.busy}
        onCommit={(value) => {
          if (!changes.busy) {
            void changes.saveCharter(
              withWorkerCap(charter, value),
              `Workers at once set to ${value}`,
            );
          }
        }}
      />
      <PauseAtLimitField
        charter={charter}
        disabled={changes.busy}
        onChange={(next, title) => void changes.saveCharter(next, title)}
      />
      <SendWorkField
        charter={charter}
        disabled={changes.busy}
        onChange={(next, title) => void changes.saveCharter(next, title)}
      />
      <WorkerPackingField
        workspaceId={state.workspace.id}
        charter={charter}
        disabled={changes.busy}
        onChange={(next, title) => void changes.saveCharter(next, title)}
      />
      <IdleCompactField
        charter={charter}
        disabled={changes.busy}
        onChange={(next, title) => void changes.saveCharter(next, title)}
      />
    </SettingsGroup>
  );
}

function Models({ state, changes, brief }: SectionProps) {
  const charter = changes.charter ?? state.charter;
  const holder = state.workspace.orchestratorThreadId;
  const orchestrator = useThreadsStore((store) =>
    holder === undefined ? undefined : store.byId[holder]?.thread,
  );
  return (
    <SettingsGroup
      label="Models"
      description={brief ? undefined : "Which models the orchestrator and its workers run on."}
      keywords={["roster", "worker models", "other models", "orchestrator model", "brief footer"]}
    >
      <ModelsAllowedBy profile={orchestrator?.profile}>
        {orchestrator !== undefined && (
          <SwitchOrchestratorAction
            thread={orchestrator}
            state={state}
            saved={ownModel(charter.orchestratorModel)}
            disabled={changes.busy}
          />
        )}
        <RosterEditor
          charter={charter}
          disabled={changes.busy || orchestrator?.sessionSwitch !== undefined}
          onChange={(next) => void changes.saveCharter(next, "Models saved")}
        />
      </ModelsAllowedBy>
      <OtherWorkerModelsField
        charter={charter}
        disabled={changes.busy}
        onChange={(next, title) => void changes.saveCharter(next, title)}
      />
      <RouteAtLimitField
        charter={charter}
        disabled={changes.busy}
        onChange={(next, title) => void changes.saveCharter(next, title)}
      />
      <WorkerBriefFooterField
        charter={charter}
        disabled={changes.busy}
        onChange={(next, title) => void changes.saveCharter(next, title)}
      />
    </SettingsGroup>
  );
}

function Merging({ state, changes, brief }: SectionProps) {
  const charter = changes.charter ?? state.charter;
  return (
    <SettingsGroup
      label="Reviews & merging"
      description={
        brief ? undefined : "What has to happen before a worker's pull request may merge."
      }
      keywords={["merge", "review", "solo", "bot"]}
    >
      <MergeReviewPolicyField
        charter={charter}
        disabled={changes.busy}
        onChange={(next) => void changes.saveCharter(next, "Merge policy saved")}
      />
      <WatchDefaultBranchField
        charter={charter}
        disabled={changes.busy}
        onChange={(next, title) => void changes.saveCharter(next, title)}
      />
    </SettingsGroup>
  );
}

function Routines({ state, projects, changes }: SectionProps) {
  return <RoutinesSection state={state} projects={projects} changes={changes} />;
}

function Scripts({ state, projects, brief }: SectionProps) {
  return (
    <SettingsGroup
      label="Project scripts"
      description={
        brief ? undefined : "Build, test, dev and other commands, one click or key away."
      }
      learnMore="Each runs in the thread's own folder, in a terminal tab named after it. Pick one from Run script in a thread's header or the palette, or press its key."
      keywords={[
        "scripts",
        "commands",
        "build",
        "test",
        "lint",
        "dev",
        "run",
        "package.json",
        "makefile",
      ]}
      testId="workspace-scripts"
    >
      {state.workspace.projectIds.map((projectId) => (
        <ProjectScriptsEditor
          key={projectId}
          projectId={projectId}
          label={
            state.workspace.projectIds.length > 1 ? projectNameOf(projects, projectId) : undefined
          }
          note={false}
        />
      ))}
      <ScriptsFileNote projects={state.workspace.projectIds.length} />
    </SettingsGroup>
  );
}

const Connectors = lazy(async () => ({
  default: (await import("./workspace-more-fields")).WorkspaceConnectorsSection,
}));

const Memory = lazy(async () => ({
  default: (await import("./workspace-more-fields")).WorkspaceMemorySection,
}));

/** A workspace's settings, a section each: the page stacks them, the dialog shows one at a time. */
export const WORKSPACE_SECTIONS: readonly WorkspaceSection[] = [
  { id: "general", label: "General", icon: SlidersHorizontal, View: General },
  { id: "permissions", label: "Permissions", icon: ShieldCheck, View: Permissions },
  { id: "workers", label: "Workers", icon: Workflow, View: Workers },
  { id: "models", label: "Models", icon: Cpu, View: Models },
  { id: "merging", label: "Reviews & merging", icon: GitMerge, View: Merging },
  { id: "routines", label: "Routines", icon: CalendarClock, View: Routines },
  { id: "scripts", label: "Project scripts", icon: SquareTerminal, View: Scripts },
  { id: "connectors", label: "Connectors", icon: Plug, View: Connectors, more: true },
  { id: "memory", label: "Memory", icon: MoonStar, View: Memory, more: true },
];
