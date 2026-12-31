import {
  autonomyOf,
  availableWorkspaceName,
  type InvalidState,
  type WorkspaceState,
} from "@gram/contracts";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { WorkspaceToStart } from "../../embedding/workspace-machines.ts";
import { subscriptionTaskCharter } from "../task-models.ts";
import type { Charter } from "./charter.ts";
import type { OrchestrationKit } from "./kit.ts";
import type { OrchestrationShape } from "./shape.ts";

/** A new workspace and its orchestrator under an id the caller chose (`OrchestrationShape.startNew`). */
export const makeStartNew =
  (
    { store, registryLock, projectsOf, findThread, workspacesChanged }: OrchestrationKit,
    deps: Pick<OrchestrationShape, "open" | "removeWorkspace"> &
      Pick<Charter, "checkCharter"> & {
        readonly machineReady: (workspace: WorkspaceToStart) => Effect.Effect<void, InvalidState>;
      },
  ): OrchestrationShape["startNew"] =>
  ({ workspaceId, projects, name, autonomy, model, workerModel, environment }) =>
    Effect.gen(function* () {
      const standing = yield* store.getWorkspace(workspaceId).pipe(Effect.option);
      if (
        environment !== undefined &&
        (Option.isNone(standing) || standing.value.workspace.orchestratorThreadId === undefined)
      )
        yield* deps.machineReady({ id: workspaceId, name: name ?? "the workspace", environment });
      const resolved = Option.isSome(standing) ? undefined : yield* projects;
      const found = yield* registryLock.withPermits(1)(
        Effect.gen(function* () {
          const existing = yield* store.getWorkspace(workspaceId).pipe(Effect.option);
          if (Option.isSome(existing)) return { state: existing.value, made: false };
          const chosen = resolved ?? (yield* projects);
          const kept = Arr.dedupe(Arr.map(chosen, ({ id }) => id));
          yield* projectsOf(kept);
          const charter = subscriptionTaskCharter(
            (yield* store.getSettings).agents,
            autonomy,
            model,
            workerModel,
          );
          yield* deps.checkCharter(undefined, charter);
          const taken = (yield* store.listWorkspaces).map(({ workspace }) => workspace.name);
          const state: WorkspaceState = {
            workspace: {
              id: workspaceId,
              name: availableWorkspaceName(name ?? chosen[0].name, taken),
              projectIds: kept,
              homeProjectId: kept[0],
              createdAt: yield* Clock.currentTimeMillis,
              ...(environment === undefined ? {} : { environment }),
            },
            charter,
          };
          yield* store.putWorkspace(state);
          return { state, made: true };
        }),
      );
      if (found.made) yield* workspacesChanged;
      const { workspace } = found.state;
      const holder =
        workspace.orchestratorThreadId === undefined
          ? undefined
          : yield* findThread(workspace.orchestratorThreadId);
      const thread = yield* deps
        .open({ workspaceId })
        .pipe(
          Effect.onError(() =>
            found.made ? deps.removeWorkspace(workspaceId).pipe(Effect.ignore) : Effect.void,
          ),
        );
      return {
        thread,
        name: workspace.name,
        autonomy: autonomyOf(found.state.charter),
        created: holder === undefined,
      };
    });
