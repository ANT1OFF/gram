import type { Thread, WorkspaceState } from "@gram/contracts";

/** Why a merge waits while its workspace is paused. */
export const PAUSED_BLOCKER = "the workspace is paused";

/** Why a merge of `thread`'s PR waits: its workspace or its feature is paused. */
export const pausedFor = (
  workspace:
    | { readonly paused?: unknown; readonly pausedFeatures?: ReadonlyArray<string> | undefined }
    | undefined,
  thread: Pick<Thread, "spawnedBy">,
): string | undefined =>
  workspace?.paused !== undefined
    ? PAUSED_BLOCKER
    : workspace !== undefined && featurePaused(workspace, thread)
      ? `the user paused feature ${thread.spawnedBy?.feature}`
      : undefined;

/** Whether the user paused the feature `thread` works on. */
export const featurePaused = (
  workspace: { readonly pausedFeatures?: ReadonlyArray<string> | undefined },
  thread: Pick<Thread, "spawnedBy">,
): boolean =>
  thread.spawnedBy !== undefined &&
  workspace.pausedFeatures?.includes(thread.spawnedBy.feature) === true;

/** Each pause in `states`, a workspace's by its id and a feature's by its workspace and name. */
export const pauseKeys = (states: ReadonlyArray<WorkspaceState>) =>
  states.flatMap((state) => [
    ...(state.paused === undefined ? [] : [state.workspace.id]),
    ...(state.pausedFeatures ?? []).map((feature) => `${state.workspace.id}\u0000${feature}`),
  ]);
