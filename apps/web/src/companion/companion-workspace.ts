import type { CompanionWorkspaces, WorkspaceState } from "@gram/contracts";

import { useSubscription } from "@/lib/effects";
import { useWorkspaces } from "@/orchestration/use-orchestration";
import { useViewWorkspace } from "@/views/view-workspace";

import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

/**
 * The workspace whose orchestrator the companion talks to: the one it is linked to, else the one
 * in view when it has an orchestrator, else the first that has one.
 */
export function useCompanionWorkspace(): WorkspaceState | undefined {
  const viewed = useViewWorkspace();
  const workspaces = useWorkspaces();
  const linkedId = useCompanion((s) => s.workspaceId);
  return pickWorkspace(workspaces, linkedId, viewed);
}

export const pickWorkspace = (
  workspaces: readonly WorkspaceState[],
  linkedId: string | undefined,
  viewed: WorkspaceState | undefined,
): WorkspaceState | undefined => {
  const linked = workspaces.find((w) => w.workspace.id === linkedId);
  if (linked !== undefined) return linked;
  if (viewed?.workspace.orchestratorThreadId !== undefined) return viewed;
  return workspaces.find((w) => w.workspace.orchestratorThreadId !== undefined) ?? viewed;
};

/** The workspaces the companion can switch to, and the one it talks to now, as the tray lists them. */
export const workspaceChoices = (
  workspaces: readonly WorkspaceState[],
  current: string | undefined,
): CompanionWorkspaces => ({
  workspaces: workspaces.map((w) => ({ id: w.workspace.id, name: w.workspace.name })),
  current,
});

/**
 * In the companion's own window: keeps the tray's Workspace menu in step with the workspaces and
 * the current one, and switches when one is picked there.
 */
export function useTrayWorkspaces(windowed: boolean, current: string | undefined): void {
  const workspaces = useWorkspaces();
  const switchTo = useCompanion((s) => s.setWorkspace);
  useSubscription(() => {
    const bridge = windowed ? desktopCompanion() : undefined;
    bridge?.setWorkspaces?.(workspaceChoices(workspaces, current));
    return undefined;
  }, [windowed, workspaces, current]);
  useSubscription(() => {
    const bridge = windowed ? desktopCompanion() : undefined;
    return bridge?.onPickWorkspace?.((id) => {
      if (workspaces.some((w) => w.workspace.id === id)) switchTo(id);
    });
  }, [windowed, workspaces, switchTo]);
}
