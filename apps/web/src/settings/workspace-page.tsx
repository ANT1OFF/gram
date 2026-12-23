import { autonomyOf, type WorkspaceId, type WorkspaceState } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Brain,
  ChevronLeft,
  ChevronRight,
  CirclePause,
  CirclePlay,
  CopyPlus,
  ListChecks,
  Trash2,
} from "lucide-react";
import { Suspense, useId, useState } from "react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Expand } from "@/motion";
import { AutonomyChip } from "@/orchestration/autonomy-chip";
import { useOpenWork } from "@/orchestration/open-work";
import { pauseText } from "@/thread/orchestration-model";
import { useThreadDialogs } from "@/thread/thread-dialogs-store";

import { RowMenuButton, type RowAction } from "./row-menu";
import { SETTINGS_STACK } from "./settings-group";
import { useWorkspaceChanges } from "./workspace-actions";
import { WORKSPACE_SECTIONS, type SectionProps, type WorkspaceChanges } from "./workspace-sections";

/** One workspace's state, the projects its sections name, and what saves a change to it. */
export function useWorkspaceSettings(workspaceId: WorkspaceId) {
  const api = useApi();
  const { data: workspaces, isPending } = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api.listWorkspaces(),
  });
  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.listProjects(),
  });
  const state = workspaces?.find((each) => each.workspace.id === workspaceId);
  const changes = useWorkspaceChanges(state);
  return { state, projects, changes, isPending };
}

/**
 * Settings → Workspaces → one workspace, every section on one page and the rarer ones folded under
 * More options. Every change saves at once and says so with Undo. From its orchestrator the same
 * sections open in a dialog (`workspace-modal.tsx`).
 */
export function WorkspaceSettingsPage({ workspaceId }: { workspaceId: WorkspaceId }) {
  const { state, projects, changes, isPending } = useWorkspaceSettings(workspaceId);

  if (isPending) return <WorkspaceLoading />;
  if (state === undefined) {
    return (
      <div className="flex flex-col gap-2 text-reading">
        <BackLink />
        <WorkspaceMissing />
      </div>
    );
  }
  const section: SectionProps = { state, projects, changes, brief: false };
  return (
    <div data-testid="workspace-page" className={cn(SETTINGS_STACK, "text-reading")}>
      <header className="flex flex-col gap-2">
        <BackLink />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2
            data-testid="workspace-page-title"
            className="min-w-0 truncate font-heading text-heading font-medium"
          >
            {state.workspace.name}
          </h2>
          <WorkspaceMarks state={state} />
          <div className="ms-auto flex shrink-0 items-center gap-1">
            <PauseButton state={state} changes={changes} />
            <Button
              size="sm"
              disabled={changes.busy}
              onClick={() => void changes.openOrchestrator()}
            >
              Open orchestrator
            </Button>
            <WorkspaceMenu state={state} changes={changes} />
          </div>
        </div>
        <WorkspaceNotices state={state} changes={changes} />
      </header>
      {WORKSPACE_SECTIONS.filter((each) => each.more !== true).map(({ id, View }) => (
        <View key={id} {...section} />
      ))}
      <MoreOptions {...section} />
    </div>
  );
}

export function WorkspaceLoading() {
  return <p className="text-reading text-muted-foreground">Loading workspace…</p>;
}

export function WorkspaceMissing() {
  return (
    <p data-testid="workspace-page-missing" className="text-reading text-muted-foreground">
      No such workspace. It may have been removed.
    </p>
  );
}

function BackLink() {
  return (
    <Link
      to="/settings/workspaces"
      data-testid="workspace-page-back"
      className="inline-flex w-fit items-center gap-0.5 rounded-sm text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <ChevronLeft aria-hidden className="size-icon-chip" />
      Workspaces
    </Link>
  );
}

/** What stands beside a workspace's name: how far it goes unasked, and that it is paused. */
export function WorkspaceMarks({ state }: { state: WorkspaceState }) {
  return (
    <>
      <AutonomyChip autonomy={autonomyOf(state.charter)} testId="workspace-autonomy" />
      {state.paused !== undefined && (
        <span
          data-testid="workspace-paused"
          className="inline-flex shrink-0 items-center gap-1 text-meta text-muted-foreground"
        >
          <CirclePause aria-hidden className="size-icon-chip" />
          Paused
        </span>
      )}
    </>
  );
}

export function PauseButton({
  state,
  changes,
}: {
  state: WorkspaceState;
  changes: WorkspaceChanges;
}) {
  const running = state.paused === undefined;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={changes.busy}
      onClick={() => void changes.setPaused(running)}
    >
      {running ? <CirclePause data-icon="inline-start" /> : <CirclePlay data-icon="inline-start" />}
      {running ? "Pause" : "Resume"}
    </Button>
  );
}

export function WorkspaceMenu({
  state,
  changes,
  onLeave,
}: {
  state: WorkspaceState;
  changes: WorkspaceChanges;
  /** Closes the dialog this is in before another opens. */
  onLeave?: () => void;
}) {
  const navigate = useNavigate();
  const openWork = useOpenWork();
  const { id: workspaceId, name } = state.workspace;
  const actions: RowAction[] = [
    {
      label: "Open work",
      icon: ListChecks,
      onSelect: () => openWork(workspaceId),
    },
    {
      label: "Memory",
      icon: Brain,
      onSelect: () => void navigate({ to: "/w/$workspaceId/memory", params: { workspaceId } }),
    },
    {
      label: "New workspace like this…",
      icon: CopyPlus,
      onSelect: () => void navigate({ to: "/new-workspace", search: { from: workspaceId } }),
    },
    {
      label: "Remove…",
      icon: Trash2,
      danger: true,
      disabled: changes.busy,
      onSelect: () => {
        onLeave?.();
        useThreadDialogs.getState().open({ kind: "removeWorkspace", workspaceId });
      },
    },
  ];
  return <RowMenuButton label={`Workspace ${name} actions`} actions={actions} />;
}

/** Why nothing new starts, and why the last change was refused. */
export function WorkspaceNotices({
  state,
  changes,
}: {
  state: WorkspaceState;
  changes: WorkspaceChanges;
}) {
  return (
    <>
      {state.paused !== undefined && (
        <p data-testid="workspace-pause-reason" className="text-meta text-muted-foreground">
          {pauseText(state.paused)}. Nothing new starts until you resume.
        </p>
      )}
      {changes.error !== undefined && (
        <p role="alert" className="text-meta text-destructive">
          {changes.error}
        </p>
      )}
    </>
  );
}

function MoreOptions(section: SectionProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const [visited, setVisited] = useState(false);
  return (
    <section aria-label="More options" className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        data-testid="workspace-advanced"
        onClick={() => {
          setVisited(true);
          setOpen(!open);
        }}
        className="flex min-h-7 items-center gap-1 rounded-sm px-1 text-meta font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-icon-chip transition-transform duration-(--dur-fast)",
            open && "rotate-90",
          )}
        />
        More options
      </button>
      <Expand open={open} id={id}>
        {visited && (
          <Suspense fallback={null}>
            <div className={SETTINGS_STACK}>
              {WORKSPACE_SECTIONS.filter((each) => each.more === true).map(({ id: key, View }) => (
                <View key={key} {...section} />
              ))}
            </div>
          </Suspense>
        )}
      </Expand>
    </section>
  );
}
