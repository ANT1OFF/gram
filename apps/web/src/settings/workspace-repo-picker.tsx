import type { Project, ProjectId, Workspace } from "@gram/contracts";

import { AddRepository } from "@/new-thread/add-repository";
import { RepositoryChecklist } from "@/orchestration/repository-checklist";
import { parentFolder } from "@/orchestration/workspace-repos";

/**
 * What Add repository opens on a workspace's page: the known repositories not in it yet, filtered
 * as typed, and a field for any other folder, `owner/repo` or git URL. Loaded as it first opens.
 */
export function WorkspaceRepoPicker({
  workspace,
  projects,
  busy,
  onToggle,
  onAdded,
  ticking,
  onTickingChange,
  onRegisteringChange,
}: {
  workspace: Workspace;
  projects: readonly Project[];
  busy: boolean;
  onToggle: (projectId: ProjectId, included: boolean) => void;
  onAdded: (project: Project) => void | Promise<void>;
  ticking: boolean;
  onTickingChange: (ticking: boolean) => void;
  onRegisteringChange: (registering: boolean) => void;
}) {
  const home = projects.find((project) => project.id === workspace.homeProjectId)?.root;
  return (
    <>
      <RepositoryChecklist
        testId="workspace-repo-picker"
        className="flex max-h-48 flex-col gap-1 overflow-y-auto"
        projects={projects}
        picked={workspace.projectIds}
        onToggle={onToggle}
        onPendingChange={onTickingChange}
        empty={null}
        hidePicked
        searchable
      />
      <AddRepository
        defaultPath={home === undefined ? undefined : parentFolder(home)}
        disabled={busy || ticking}
        onPendingChange={onRegisteringChange}
        onAdded={onAdded}
      />
    </>
  );
}
