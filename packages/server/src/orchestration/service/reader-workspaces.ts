import {
  type InvalidState,
  NotFound,
  type Project,
  type ProjectId,
  type StartTaskInput,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  currentReader,
  readerMayWorkspace,
  touchesUnreadable,
} from "../../embedding/readable-by.ts";
import type { ThreadStoreShape } from "../../persistence/thread-store.ts";
import { currentCaller } from "../../host/ownership.ts";
import { admitOwner } from "../../host/workspace-owner.ts";

/**
 * The one-project workspace of `projectId` among `states`, for this fiber's reader. A project
 * whose workspace is someone else's, or whose folder is a private thread's (a profile's home), is
 * answered as no such project: a call naming it never reaches that workspace, nor makes another
 * over the same folder. Of workspaces with an owner (`WorkspaceState.owner`), the caller's own
 * comes first, and another person's is never it: two people each keep one over the same project.
 */
export const projectWorkspaceOf = (
  states: ReadonlyArray<WorkspaceState>,
  projectId: ProjectId,
  projects: ReadonlyArray<Pick<Project, "id" | "root">>,
): Effect.Effect<WorkspaceState | undefined, NotFound> =>
  Effect.gen(function* () {
    const reader = yield* currentReader;
    const caller = yield* currentCaller;
    const own = states.filter(
      (row) => row.workspace.projectIds.length === 1 && row.workspace.projectIds[0] === projectId,
    );
    const root = projects.find((project) => project.id === projectId)?.root;
    const hidden =
      own.some((row) => !readerMayWorkspace(reader, row.workspace, "act")) ||
      (root !== undefined && touchesUnreadable(reader, [root], "act"));
    if (hidden) return yield* new NotFound({ entity: "project", id: projectId });
    if (caller === undefined) return own[0];
    return (
      own.find((row) => row.owner !== undefined && row.owner === caller.person) ??
      own.find((row) => row.owner === undefined)
    );
  });

/** The workspace a task targets, admitted, or none where its project has none yet. */
export const targetWorkspaceOf = (
  store: Pick<ThreadStoreShape, "getWorkspace" | "listProjects" | "listWorkspaces">,
  target: StartTaskInput["target"],
): Effect.Effect<WorkspaceState | undefined, NotFound | InvalidState> =>
  Effect.gen(function* () {
    const state =
      "workspaceId" in target
        ? yield* store.getWorkspace(target.workspaceId)
        : yield* projectWorkspaceOf(
            yield* store.listWorkspaces,
            target.projectId,
            yield* store.listProjects,
          );
    if (state !== undefined) yield* admitWorkspaceReader(state);
    return state;
  });

/**
 * Refuses `state` unless this fiber's reader may act on it, with the answer a workspace that
 * doesn't exist gets: however a call named it, by id, by its project or through a tool. One they
 * may read but not change, being someone else's, is refused saying so (`admitOwner`).
 */
export const admitWorkspaceReader = (
  state: WorkspaceState,
): Effect.Effect<void, NotFound | InvalidState> =>
  Effect.gen(function* () {
    if (!readerMayWorkspace(yield* currentReader, state.workspace, "act"))
      return yield* new NotFound({ entity: "workspace", id: state.workspace.id });
    yield* admitOwner(state);
  });
