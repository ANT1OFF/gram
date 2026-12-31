import type { WorkspaceId } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type { SharedTree } from "./tree.ts";

/**
 * Runs `pass` in each workspace's store worker, behind the changes that wait there, and is done
 * when all of them are. A worker too far behind to take it is passed over.
 */
export const settleAll = (
  watched: ReadonlyMap<WorkspaceId, unknown>,
  offer: (
    workspaceId: WorkspaceId,
    task: (tree: SharedTree) => Effect.Effect<void>,
    giveUp: () => void,
  ) => boolean,
  pass: (workspaceId: WorkspaceId, tree: SharedTree) => Effect.Effect<unknown>,
): Effect.Effect<void> =>
  Effect.suspend(() =>
    Effect.forEach(
      watched.keys(),
      (workspaceId) => {
        const done = Deferred.makeUnsafe<void>();
        const finish = () => void Deferred.doneUnsafe(done, Effect.void);
        return offer(
          workspaceId,
          (tree) =>
            pass(workspaceId, tree).pipe(Effect.ensuring(Effect.sync(finish)), Effect.asVoid),
          finish,
        )
          ? Deferred.await(done)
          : Effect.void;
      },
      { concurrency: "unbounded", discard: true },
    ),
  );
