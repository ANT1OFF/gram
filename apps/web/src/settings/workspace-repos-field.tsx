import type { Project, ProjectId, Workspace } from "@gram/contracts";
import { ChevronRight, FolderGit2, X } from "lucide-react";
import { lazy, Suspense, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { useEmbedShell } from "@/embed/store";
import { cn } from "@/lib/utils";
import { ExpandPresence } from "@/motion";
import { folderPlace } from "@/new-thread/path";
import { useHome } from "@/new-thread/use-folder";

import { Field } from "./fields";
import { projectNameOf } from "./workspace-settings-model";

const WorkspaceRepoPicker = lazy(async () => ({
  default: (await import("./workspace-repo-picker")).WorkspaceRepoPicker,
}));

/**
 * A workspace's repositories, one short row each with its folder and Remove, and behind Add
 * repository the known ones it could add, filtered as typed, above a field for any other folder,
 * `owner/repo` or git URL.
 */
export function WorkspaceReposField({
  workspace,
  projects,
  busy,
  error,
  onToggle,
  onAdded,
  registering,
  onRegisteringChange,
}: {
  workspace: Workspace;
  projects: readonly Project[];
  busy: boolean;
  error: string | undefined;
  onToggle: (projectId: ProjectId, included: boolean) => void;
  onAdded: (project: Project) => void | Promise<void>;
  /** Whether a typed or chosen repository is being registered, which also holds the home select. */
  registering: boolean;
  onRegisteringChange: (registering: boolean) => void;
}) {
  const [ticking, setTicking] = useState(false);
  const [picking, setPicking] = useState(false);
  const pickerId = useId();

  return (
    <Field label="Repositories" description="Where the orchestrator may start workers.">
      <WorkspaceRepoRows
        projectIds={workspace.projectIds}
        homeProjectId={workspace.homeProjectId}
        projects={projects}
        disabled={busy || ticking || registering}
        onRemove={(projectId) => onToggle(projectId, false)}
      />
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="w-fit"
        data-testid="workspace-add-repo"
        aria-expanded={picking}
        aria-controls={pickerId}
        onClick={() => setPicking(!picking)}
      >
        <ChevronRight
          data-icon="inline-start"
          aria-hidden
          className={cn("transition-transform duration-(--dur-fast)", picking && "rotate-90")}
        />
        Add repository
      </Button>
      <ExpandPresence open={picking} id={pickerId}>
        <div className="flex flex-col gap-2 pt-1">
          <Suspense
            fallback={<p className="text-meta text-muted-foreground">Loading repositories…</p>}
          >
            <WorkspaceRepoPicker
              workspace={workspace}
              projects={projects}
              busy={busy}
              onToggle={onToggle}
              onAdded={onAdded}
              ticking={ticking}
              onTickingChange={setTicking}
              onRegisteringChange={onRegisteringChange}
            />
          </Suspense>
        </div>
      </ExpandPresence>
      {error !== undefined && (
        <p role="alert" className="text-meta text-destructive">
          {error}
        </p>
      )}
    </Field>
  );
}

/** The repositories. A folder on an embedding app's machine is no place a person knows, so it goes unsaid. */
function WorkspaceRepoRows({
  projectIds,
  homeProjectId,
  projects,
  disabled,
  onRemove,
}: {
  projectIds: readonly ProjectId[];
  homeProjectId: ProjectId;
  projects: readonly Project[];
  disabled: boolean;
  onRemove: (projectId: ProjectId) => void;
}) {
  const home = useHome();
  const hosted = useEmbedShell((shell) => shell.environments !== undefined);
  return (
    <ul data-testid="workspace-repos" className="flex flex-col">
      {projectIds.map((projectId) => {
        const root = projects.find((project) => project.id === projectId)?.root;
        const name = projectNameOf(projects, projectId);
        return (
          <li
            key={projectId}
            data-testid="workspace-repo"
            title={root}
            className="flex min-h-7 min-w-0 items-center gap-2 rounded-md ps-1 hover:bg-accent/30"
          >
            <FolderGit2 aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
            <span className="shrink-0">{name}</span>
            {root !== undefined && !hosted && (
              <span className="min-w-0 truncate font-mono text-meta text-muted-foreground">
                {folderPlace(root, home)}
              </span>
            )}
            {projectId === homeProjectId && projectIds.length > 1 && (
              <span className="shrink-0 text-meta text-muted-foreground">Home</span>
            )}
            <Button
              size="icon-xs"
              variant="ghost"
              className="ms-auto shrink-0"
              aria-label={`Remove ${name}`}
              disabled={disabled}
              onClick={() => onRemove(projectId)}
            >
              <X aria-hidden />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
