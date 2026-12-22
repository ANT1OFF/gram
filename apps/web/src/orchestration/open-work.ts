import type { ThreadId, WorkspaceId } from "@gram/contracts";
import { useNavigate } from "@tanstack/react-router";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { appPathname } from "@/lib/app-path";
import { useLayoutStore } from "@/stores/layout";
import { useThreadDialogs } from "@/thread/thread-dialogs-store";
import { useViewStore } from "@/views/view-store";

import { useWorkspaces } from "./use-orchestration";
import { showWorkersTab } from "./workers-tab";

/** Opens a workspace on its work: its orchestrator's chat with the Work list beside it. */
export function useOpenWork(): (workspaceId: WorkspaceId) => void {
  const api = useApi();
  const navigate = useNavigate();
  const workspaces = useWorkspaces();
  const show = (threadId: ThreadId) => {
    useViewStore.getState().setQuiet(false);
    if (appPathname() === `/t/${threadId}`) return showWorkersTab();
    useLayoutStore.getState().openThread(threadId);
    void navigate({ to: "/t/$threadId", params: { threadId } }).then(showWorkersTab);
  };
  return (workspaceId) => {
    const state = workspaces.find((each) => each.workspace.id === workspaceId);
    const threadId = state?.workspace.orchestratorThreadId;
    if (threadId !== undefined) return show(threadId);
    api
      .openOrchestrator({ workspaceId })
      .then((thread) => show(thread.id))
      .catch((error: unknown) =>
        useThreadDialogs.getState().fail(`Couldn't open the work: ${errorMessage(error)}`),
      );
  };
}
