import type { ProjectId, ProjectScript, ProjectScripts, ThreadId } from "@gram/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import type { Api } from "@/api/types";
import { openThreadPanel } from "@/components/git-badges";
import { runScript, terminalProblem } from "@/panels/terminal/terminals-store";
import { useThreadsStore } from "@/stores/threads";

export const projectScriptsKey = (projectId: ProjectId | undefined) =>
  ["projectScripts", projectId] as const;

const PROJECT_SCRIPTS_FRESH_MS = 60_000;

/**
 * The project's saved scripts and suggestions. Passive mounts (header, shortcuts) share the
 * project-scoped cache across thread switches; interactive views (the scripts editor, the palette,
 * and opening the Run script menu) ask for a fresh read so hand edits show without a reload.
 */
export function useProjectScripts(
  projectId: ProjectId | undefined,
  enabled = true,
  options?: { readonly refreshOnMount?: boolean },
) {
  const api = useApi();
  return useQuery({
    queryKey: projectScriptsKey(projectId),
    queryFn: () => api.projectScripts(projectId!),
    enabled: projectId !== undefined && enabled,
    staleTime: PROJECT_SCRIPTS_FRESH_MS,
    ...(options?.refreshOnMount === true ? { refetchOnMount: "always" as const } : {}),
  });
}

/** Saves the project's scripts and puts what the server read back in the cache. */
export function useSaveProjectScripts(projectId: ProjectId) {
  const api = useApi();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (scripts: readonly ProjectScript[]) => api.saveProjectScripts(projectId, scripts),
    onSuccess: (saved: ProjectScripts) =>
      queryClient.setQueryData(projectScriptsKey(projectId), saved),
  });
  return {
    save: mutation.mutateAsync,
    saving: mutation.isPending,
    error: mutation.error === null ? undefined : errorMessage(mutation.error),
    reset: mutation.reset,
  };
}

/** The project a thread works in. */
export const useThreadProject = (threadId: ThreadId | undefined): ProjectId | undefined =>
  useThreadsStore((s) => (threadId === undefined ? undefined : s.byId[threadId]?.thread.projectId));

/**
 * Runs `name` for the thread: the terminal panel opens on the script's tab, which a re-run reuses.
 * Only a click or the script's own key calls this.
 */
export function startScript(api: Api, threadId: ThreadId, name: string): void {
  const running = runScript(api, threadId, name);
  openThreadPanel(threadId, "terminal");
  running.catch((error: unknown) =>
    useThreadsStore.getState().applyEvent({
      type: "notify",
      kind: "error",
      title: `Couldn't run ${name}`,
      body: terminalProblem(error),
    }),
  );
}
