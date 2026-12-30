import type { ThreadId, WorkspaceId } from "@gram/contracts";
import { useParams } from "@tanstack/react-router";

import { useThreadsStore } from "@/stores/threads";
import { useViewWorkspace } from "@/views/view-workspace";

import { useEmbedShell, usePaneChrome } from "./store";

/**
 * The workspace whose own page the window is on: its orchestrator's thread, a worker's or its
 * Memory. On any other page the window still has a workspace for its lists (`useViewWorkspace`), but
 * is not on it.
 */
export function useWorkspaceAt() {
  const params: { threadId?: ThreadId; workspaceId?: WorkspaceId } = useParams({ strict: false });
  const at = useThreadsStore((s) =>
    params.threadId === undefined
      ? params.workspaceId
      : s.byId[params.threadId]?.thread.workspaceId,
  );
  const workspace = useViewWorkspace()?.workspace;
  return workspace !== undefined && workspace.id === at ? workspace : undefined;
}

/** Whether the title bar has the embedding app's control for `workspaceId` (`workspaceAction`). */
export function useActionStandsFor(workspaceId: WorkspaceId | undefined): boolean {
  const supplied = useEmbedShell((s) => s.workspaceAction !== undefined);
  const pane = usePaneChrome();
  const at = useWorkspaceAt()?.id;
  return supplied && !pane && at !== undefined && at === workspaceId;
}
