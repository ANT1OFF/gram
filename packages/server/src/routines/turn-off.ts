import type { RoutineId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { OrchestrationShape } from "../orchestration/service.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { ChangeHolds } from "../persistence/words-sources.ts";
import { routineText } from "../persistence/workspace-texts.ts";

/**
 * Turns off the routines `keys` names, as the user's own switch does, and says so to their
 * workspace's orchestrator: the outside scheduler says that whoever they run for is gone.
 */
export const turnOffRoutines = (
  store: Pick<ThreadStoreShape, "listWorkspaces">,
  orchestration: Pick<OrchestrationShape, "editCharter" | "noteQuietly">,
  keyOf: (workspaceId: WorkspaceId, id: RoutineId) => string,
  keys: ReadonlySet<string>,
) =>
  Effect.gen(function* () {
    for (const { workspace, charter } of yield* store.listWorkspaces) {
      const named = (routine: { readonly id?: RoutineId | undefined }) =>
        routine.id !== undefined && keys.has(keyOf(workspace.id, routine.id));
      const going = (charter.routines ?? []).filter((each) => each.off !== true && named(each));
      if (going.length === 0) continue;
      yield* orchestration
        .editCharter(workspace.id, (standing) => ({
          ...standing,
          routines: (standing.routines ?? []).map((each) =>
            named(each) ? { ...each, off: true as const } : each,
          ),
        }))
        .pipe(Effect.provideService(ChangeHolds, []));
      yield* orchestration.noteQuietly(
        workspace.id,
        `Turned off, since the person they ran for has left: ${going.map(({ name }) => `"${name}"`).join(", ")}.`,
        going.flatMap(({ id }) => (id === undefined ? [] : [routineText(id)])),
      );
    }
  }).pipe(Effect.orDie);
