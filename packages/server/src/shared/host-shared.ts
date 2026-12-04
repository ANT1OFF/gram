import { InvalidState, type WorkspaceId } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import {
  isSharedWorkspaceId,
  type SharedListing,
  type SharedPart,
  type SharedStandInPlace,
} from "@gram/contracts/server";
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
  /**
   * Places stand-ins (`SharedStandInTree.placeStandIn`), one answer each. Present only on a
   * machine that keeps a lazy copy (`shared-lazy`): its absence is what keeps a round a full one.
   */
  readonly placeStandIns?: (
    workspaceId: WorkspaceId,
    standIns: ReadonlyArray<SharedStandInPlace>,
  ) => Effect.Effect<ReadonlyArray<boolean>, E>;
}

const NO_SHARED = Effect.fail(new HostFailed({ message: "This host keeps no shared folders." }));

/** What a host that keeps no lazy copies answers when asked to place stand-ins. */
export const NO_STAND_INS = () =>
  Effect.fail(new HostFailed({ message: "This host keeps full copies of shared folders." }));

/** A host's shared folders as its protocol serves them: one that keeps none fails every call. */
export const sharedOf = <E>(shared: HostShared<E> | undefined): HostShared<E | HostFailed> =>
  shared ?? {
    open: () => NO_SHARED,
    list: () => NO_SHARED,
    read: () => NO_SHARED,
    write: () => NO_SHARED,
    remove: () => NO_SHARED,
    placeStandIns: () => NO_SHARED,
  };

/** One workspace's mirror on a machine, as one side of a sync. */
export const sideOf = <E>(shared: HostShared<E>, workspaceId: WorkspaceId): SharedSide => ({
  list: shared.list(workspaceId),
  read: (path, offset, length) => shared.read(workspaceId, path, offset, length),
  write: (write) => shared.write(workspaceId, write),
  remove: (path, ifMatch) => shared.remove(workspaceId, path, ifMatch),
  ...(shared.placeStandIns === undefined
    ? {}
    : { placeStandIns: (standIns) => shared.placeStandIns!(workspaceId, standIns) }),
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
 * this host still names `shared-lazy`. Only a `lazy` one places new stand-ins.
 */
export const sharedOnHost = (
  root: string,
  options: { readonly lazy?: boolean } = {},
): HostShared<InvalidState> => {
  const treeOf = sharedTrees(root, () => ({}), withStandIns);
  const placeStandIns: NonNullable<HostShared<InvalidState>["placeStandIns"]> = (
    workspaceId,
    standIns,
  ) =>
    treeOf(workspaceId).pipe(
      Effect.flatMap((tree) =>
        Effect.forEach(standIns, ({ ifMatch, evict, ...standIn }) =>
          (evict === true ? tree.evict : tree.placeStandIn)(standIn, ifMatch).pipe(
            Effect.map(({ placed }) => placed),
            Effect.orElseSucceed(() => false),
          ),
        ),
      ),
    );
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
    ...(options.lazy === true ? { placeStandIns } : {}),
  };
};

type SharedRequest = { readonly workspaceId: WorkspaceId };

/** The host protocol's handlers of the shared folder's calls, for a host that may keep none. */
export const sharedServed = <E>(served: HostShared<E> | undefined) => {
  const shared = sharedOf(served);
  return {
    "host.shared.open": ({ workspaceId }: SharedRequest) => shared.open(workspaceId),
    "host.shared.list": ({ workspaceId }: SharedRequest) => shared.list(workspaceId),
    "host.shared.read": ({
      workspaceId,
      path,
      offset,
      length,
    }: SharedRequest & {
      readonly path: string;
      readonly offset: number;
      readonly length: number;
    }) => shared.read(workspaceId, path, offset, length),
    "host.shared.write": ({ workspaceId, ...write }: SharedRequest & SharedWrite) =>
      shared.write(workspaceId, write),
    "host.shared.remove": ({
      workspaceId,
      path,
      ifMatch,
    }: SharedRequest & { readonly path: string; readonly ifMatch: string }) =>
      shared.remove(workspaceId, path, ifMatch),
    "host.shared.standIns": ({
      workspaceId,
      standIns,
    }: SharedRequest & { readonly standIns: ReadonlyArray<SharedStandInPlace> }) =>
      (shared.placeStandIns ?? NO_STAND_INS)(workspaceId, standIns).pipe(
        Effect.map((placed) => ({ placed })),
      ),
  };
};

type Call<P, A, U> = (payload: P) => Effect.Effect<A, U>;

/**
 * A host's shared folders as a control plane asks them: each call made on the host protocol's
 * `client` and passed through `through`. Stand-ins are asked of a host that names `shared-lazy`
 * only, which is what makes a round with it a lazy one.
 */
export const sharedCalls = <U, E>(
  client: {
    readonly "host.shared.open": Call<SharedRequest, { readonly path: string }, U>;
    readonly "host.shared.list": Call<SharedRequest, SharedListing, U>;
    readonly "host.shared.read": Call<
      SharedRequest & { path: string; offset: number; length: number },
      SharedPart,
      U
    >;
    readonly "host.shared.write": Call<
      SharedRequest & SharedWrite,
      { readonly placed: boolean },
      U
    >;
    readonly "host.shared.remove": Call<
      SharedRequest & { path: string; ifMatch: string },
      { readonly removed: boolean },
      U
    >;
    readonly "host.shared.standIns": Call<
      SharedRequest & { standIns: ReadonlyArray<SharedStandInPlace> },
      { readonly placed: ReadonlyArray<boolean> },
      U
    >;
  },
  through: <A>(call: Effect.Effect<A, U>) => Effect.Effect<A, E>,
  lazy: boolean,
): HostShared<E> => ({
  open: (workspaceId) => through(client["host.shared.open"]({ workspaceId })),
  list: (workspaceId) => through(client["host.shared.list"]({ workspaceId })),
  read: (workspaceId, path, offset, length) =>
    through(client["host.shared.read"]({ workspaceId, path, offset, length })),
  write: (workspaceId, write) => through(client["host.shared.write"]({ workspaceId, ...write })),
  remove: (workspaceId, path, ifMatch) =>
    through(client["host.shared.remove"]({ workspaceId, path, ifMatch })),
  ...(lazy
    ? {
        placeStandIns: (workspaceId, standIns) =>
          through(client["host.shared.standIns"]({ workspaceId, standIns })).pipe(
            Effect.map(({ placed }) => placed),
          ),
      }
    : {}),
});
