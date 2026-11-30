import {
  COMPANION_ALL_WORKSPACES,
  type CompanionWorkspaces,
  type OrchestratorLedger,
  type ThreadId,
  type ThreadSummary,
  type WorkspaceState,
} from "@gram/contracts";

import { useMemo } from "react";

import { useSubscription } from "@/lib/effects";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useWorkspaces } from "@/orchestration/use-orchestration";
import { useViewWorkspace } from "@/views/view-workspace";

import { tasksOf, type CompanionTask } from "./companion-model";
import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

/** The companion's scope now: every workspace (the default) or one, and where typing goes. */
export function useCompanionScope(): CompanionScope {
  const viewed = useViewWorkspace();
  const workspaces = useWorkspaces();
  const linkedId = useCompanion((s) => s.workspaceId);
  const all = useCompanion((s) => s.all);
  const sendTo = useCompanion((s) => s.sendTo);
  return useMemo(
    () => scopeOf({ workspaces, all, linkedId, sendTo, viewed }),
    [workspaces, all, linkedId, sendTo, viewed],
  );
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
 * What the companion follows. In "All workspaces" it follows every workspace and `target` is the
 * one a typed message goes to; else it follows `target` alone.
 */
export interface CompanionScope {
  readonly all: boolean;
  readonly followed: readonly WorkspaceState[];
  readonly target: WorkspaceState | undefined;
}

const hasOrchestrator = (w: WorkspaceState | undefined): w is WorkspaceState =>
  w?.workspace.orchestratorThreadId !== undefined;

/**
 * The scope for `all`: every workspace, with a typed message going to `sendTo`'s orchestrator when
 * it has one, else the linked workspace's, else the first that has one. Not `all`: the linked or
 * picked workspace alone, as `pickWorkspace` finds it.
 */
export function scopeOf(input: {
  readonly workspaces: readonly WorkspaceState[];
  readonly all: boolean;
  readonly linkedId: string | undefined;
  readonly sendTo: string | undefined;
  readonly viewed: WorkspaceState | undefined;
}): CompanionScope {
  const { workspaces, linkedId, sendTo, viewed } = input;
  if (!input.all) {
    const target = pickWorkspace(workspaces, linkedId, viewed);
    return { all: false, followed: target === undefined ? [] : [target], target };
  }
  const byId = (id: string | undefined) => workspaces.find((w) => w.workspace.id === id);
  const target = [byId(sendTo), byId(linkedId), viewed, ...workspaces].find(hasOrchestrator);
  return { all: true, followed: workspaces, target };
}

/**
 * What needs the person in the scope: everything in "All workspaces", threads outside any
 * workspace too; one workspace's otherwise, or everything when no workspace is known.
 */
export function scopedNeeds(
  items: readonly NeedsYouItem[],
  scope: CompanionScope,
): readonly NeedsYouItem[] {
  if (scope.all || scope.target === undefined) return items;
  return items.filter((item) => item.workspaceId === scope.target?.workspace.id);
}

/**
 * The work the companion follows: the target's tasks, or in "All workspaces" every workspace's,
 * each named with its workspace, newest first.
 */
export function scopedTasks(
  ledgers: ReadonlyMap<string, Pick<OrchestratorLedger, "features">>,
  scope: CompanionScope,
): readonly CompanionTask[] {
  if (!scope.all) return tasksOf(ledgers.get(scope.target?.workspace.id ?? ""));
  return scope.followed
    .flatMap(({ workspace }) =>
      tasksOf(ledgers.get(workspace.id)).map((task) => ({
        ...task,
        workspace: workspace.name,
        workspaceId: workspace.id,
      })),
    )
    .toSorted((a, b) => b.at - a.at);
}

/**
 * The orchestrator a pick about `threadId` goes to: the orchestrator of the workspace the thread
 * is in, never another workspace's, and `undefined` when that workspace has none. A thread in no
 * workspace goes to `fallback`, the orchestrator the companion talks to.
 */
export function orchestratorFor(
  threadId: ThreadId | undefined,
  threads: Readonly<Record<string, ThreadSummary | undefined>>,
  workspaces: readonly WorkspaceState[],
  fallback: ThreadId | undefined,
): ThreadId | undefined {
  if (threadId === undefined) return fallback;
  if (workspaces.some((w) => w.workspace.orchestratorThreadId === threadId)) return threadId;
  const workspaceId = threads[threadId]?.thread.workspaceId;
  if (workspaceId === undefined) return fallback;
  return workspaces.find((w) => w.workspace.id === workspaceId)?.workspace.orchestratorThreadId;
}

/** The tray's and Customize's current choice: every workspace, or the one followed. */
export const currentChoice = (scope: CompanionScope): string | undefined =>
  scope.all ? COMPANION_ALL_WORKSPACES : scope.target?.workspace.id;

/**
 * In the companion's own window: keeps the tray's Workspace menu in step with the workspaces and
 * the current one, and switches when one is picked there.
 */
export function useTrayWorkspaces(windowed: boolean, current: string | undefined): void {
  const workspaces = useWorkspaces();
  const switchTo = useCompanion((s) => s.setWorkspace);
  const all = useCompanion((s) => s.setAll);
  useSubscription(() => {
    const bridge = windowed ? desktopCompanion() : undefined;
    bridge?.setWorkspaces?.(workspaceChoices(workspaces, current));
    return undefined;
  }, [windowed, workspaces, current]);
  useSubscription(() => {
    const bridge = windowed ? desktopCompanion() : undefined;
    return bridge?.onPickWorkspace?.((id) => {
      if (id === COMPANION_ALL_WORKSPACES) all();
      else if (workspaces.some((w) => w.workspace.id === id)) switchTo(id);
    });
  }, [windowed, workspaces, switchTo, all]);
}
