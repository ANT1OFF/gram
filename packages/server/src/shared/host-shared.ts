import { InvalidState, type WorkspaceId } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import { isSharedWorkspaceId, type SharedListing, type SharedPart } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { join, resolve } from "node:path";
import type { SharedSide } from "./sync.ts";
import { withStandIns } from "./stand-in-tree.ts";
import { sharedTree, type SharedTree, type SharedWrite } from "./tree.ts";

/** A machine's shared-folder mirrors, by workspace; `E` is how a call fails. */
export interface HostShared<E = unknown> {
  readonly open: (workspaceId: WorkspaceId) => Effect.Effect<{ readonly path: string }, E>;
  readonly list: (workspaceId: WorkspaceId) => Effect.Effect<SharedListing, E>;
  readonly read: (
    workspaceId: WorkspaceId,
    path: string,
    offset: number,
    length: number,
  ) => Effect.Effect<SharedPart, E>;
  readonly write: (
    workspaceId: WorkspaceId,
    write: SharedWrite,
  ) => Effect.Effect<{ readonly placed: boolean }, E>;
  readonly remove: (
    workspaceId: WorkspaceId,
    path: string,
    ifMatch: string,
  ) => Effect.Effect<{ readonly removed: boolean }, E>;
}

const NO_SHARED = Effect.fail(new HostFailed({ message: "This host keeps no shared folders." }));

/** A host's shared folders as its protocol serves them: one that keeps none fails every call. */
export const sharedOf = <E>(shared: HostShared<E> | undefined): HostShared<E | HostFailed> =>
  shared ?? {
    open: () => NO_SHARED,
    list: () => NO_SHARED,
    read: () => NO_SHARED,
    write: () => NO_SHARED,
    remove: () => NO_SHARED,
  };

/** One workspace's mirror on a machine, as one side of a sync. */
export const sideOf = <E>(shared: HostShared<E>, workspaceId: WorkspaceId): SharedSide => ({
  list: shared.list(workspaceId),
  read: (path, offset, length) => shared.read(workspaceId, path, offset, length),
  write: (write) => shared.write(workspaceId, write),
  remove: (path, ifMatch) => shared.remove(workspaceId, path, ifMatch),
});

/** A tree for each workspace under `root`, made as each is first named, as `kind` makes it. */
export const sharedTrees = <T extends SharedTree>(
  root: string,
  optionsOf: (workspaceId: string) => Parameters<typeof sharedTree>[2],
  kind: (tree: SharedTree) => T,
) => {
  const base = resolve(root);
  const trees = new Map<string, T>();
  return (workspaceId: string): Effect.Effect<T, InvalidState> => {
    if (!isSharedWorkspaceId(workspaceId))
      return Effect.fail(new InvalidState({ message: `Not a workspace id: ${workspaceId}` }));
    let tree = trees.get(workspaceId);
    if (tree === undefined) {
      tree = kind(sharedTree(join(base, workspaceId), undefined, optionsOf(workspaceId)));
      trees.set(workspaceId, tree);
    }
    return Effect.succeed(tree);
  };
};

/**
 * This machine's mirrors under `root`, as its host serves them: each knows stand-ins, so a file a
 * lazy round left on the control plane is listed as `remote`, never as missing, whether or not
 * this host still names `shared-lazy`.
 */
export const sharedOnHost = (root: string): HostShared<InvalidState> => {
  const treeOf = sharedTrees(root, () => ({}), withStandIns);
  return {
    open: (workspaceId) =>
      treeOf(workspaceId).pipe(
        Effect.flatMap((tree) => tree.open),
        Effect.map((path) => ({ path })),
      ),
    list: (workspaceId) => treeOf(workspaceId).pipe(Effect.flatMap((tree) => tree.list)),
    read: (workspaceId, path, offset, length) =>
      treeOf(workspaceId).pipe(Effect.flatMap((tree) => tree.read(path, offset, length))),
    write: (workspaceId, write) =>
      treeOf(workspaceId).pipe(
        Effect.flatMap((tree) => tree.write(write)),
        Effect.map(({ placed }) => ({ placed })),
      ),
    remove: (workspaceId, path, ifMatch) =>
      treeOf(workspaceId).pipe(
        Effect.flatMap((tree) => tree.remove(path, ifMatch)),
        Effect.map(({ removed }) => ({ removed })),
      ),
  };
};
