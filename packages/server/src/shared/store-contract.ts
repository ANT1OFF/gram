import type { HostId, WorkspaceId } from "@gram/contracts";
import type { SharedListing } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import type { SharedRefused, SharedStoreAccess, SharedStoreChanging } from "./store-actions.ts";
import type { SharedPlan, SharedSide } from "./sync.ts";
import type { SetAside, SharedTree } from "./tree.ts";

/** What the store is short of, for a notice: it couldn't keep a body, or it is past its ceiling. */
export type SharedStoreTrouble = "failing" | "full";

/** Where the log stood around one round, for the machine's position in it. */
export interface SharedLogCount {
  /** The latest version before either side was listed. */
  readonly before: number;
  /** The latest version once the round ended. */
  readonly after: number;
  /** How many of the versions between the round itself logged. */
  readonly mine: number;
}

/** One round's sides, keeping what they place and replace, and what it was told of the plan. */
export interface SharedRoundStore {
  readonly server: SharedSide;
  readonly host: SharedSide;
  readonly planned: (
    plan: SharedPlan,
    server: SharedListing,
    host: SharedListing,
  ) => Effect.Effect<void>;
  /** Where the log stood around the round; `undefined` when it couldn't be read in time. */
  readonly counted: Effect.Effect<SharedLogCount | undefined>;
  /**
   * Run when the round ends however it ends, cut off included: hands the store what the round's
   * copies to the machine left, so a machine's version read in for one is never dropped.
   */
  readonly ended: Effect.Effect<void>;
}

export interface SharedStore {
  /**
   * Starts the workspace's store, once the control plane's folder is there: one fiber that logs
   * the changes rounds hand it, in order, and lists the folder every `every` for what its own
   * threads changed. It stops when the workspace is removed or the server stops.
   */
  readonly watch: (workspaceId: WorkspaceId, tree: SharedTree) => Effect.Effect<void>;
  /** Moves a file a write replaces in `workspaceId`'s folder aside for the store, by a rename. */
  readonly setAside: (
    workspaceId: WorkspaceId,
    absolute: string,
    size: number,
  ) => Promise<SetAside | undefined>;
  /** Told where the control plane's folder put a file a round deleted, for the store to copy. */
  readonly trashed: (absolute: string, kept: string) => void;
  /** Wraps one round's sides with `hostId`, the control plane's being `tree`; never waits on the store. */
  readonly forRound: (
    hostId: HostId,
    workspaceId: WorkspaceId,
    tree: SharedTree,
    host: SharedSide,
    options: { readonly counting: boolean; readonly enough: () => boolean },
  ) => Effect.Effect<SharedRoundStore>;
  /** The workspace's latest version; `undefined` when the log can't be read in time. */
  readonly last: (workspaceId: WorkspaceId) => Effect.Effect<number | undefined>;
  /**
   * For each path whose latest entry is a tool's delete (`shared_rm`, `shared_archive`), the hash
   * of the version it removed; `undefined` when the log can't be read in time, which a round takes
   * as not knowing, not as none.
   */
  readonly intended: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<ReadonlyMap<string, string> | undefined>;
  /**
   * Runs `use` in the workspace's store worker, on the log as it is now and when the folder was
   * last listed into it; fails when the store isn't running for the workspace or is too far
   * behind to take it.
   */
  readonly act: <A>(
    workspaceId: WorkspaceId,
    use: (access: SharedStoreAccess) => Effect.Effect<A, SharedRefused>,
  ) => Effect.Effect<A, SharedRefused>;
  /**
   * As `act`, for a tool that writes: `use` runs once a listing has brought the log in step with
   * the control plane's folder, and may keep bodies and log what it does.
   */
  readonly change: <A>(
    workspaceId: WorkspaceId,
    use: (access: SharedStoreChanging) => Effect.Effect<A, SharedRefused>,
  ) => Effect.Effect<A, SharedRefused>;
}

/** A round's sides as they are, where there is no store to keep versions in. */
export const unkeptRound = (server: SharedSide, host: SharedSide): SharedRoundStore => ({
  server,
  host,
  planned: () => Effect.void,
  ended: Effect.void,
  counted: Effect.succeed(undefined),
});
