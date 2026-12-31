import {
  effectiveCheckout,
  type HostId,
  hostOf,
  isLocalHost,
  type Thread,
  type ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import type * as Effect from "effect/Effect";
import type { SqlError } from "../platform/unstable.ts";
import { sharedWorkspaceOf } from "./shared-workspace.ts";

/**
 * Which agent tool made a change, when one did: `rm` and `archive` delete, `restore` writes an
 * earlier version back. A change the sync or a listing found has none.
 */
export type SharedCause = "rm" | "archive" | "restore";

/** Whether `value` names one of the tools that make a change. */
export const isCause = (value: string | null): value is SharedCause =>
  value === "rm" || value === "archive" || value === "restore";

/** One change in a workspace's shared folder, as the control plane's log keeps it. */
export interface SharedVersion {
  /** The workspace's own count of changes: version `seq` of the folder. */
  readonly seq: number;
  readonly path: string;
  /** The body's hash in the store; absent for a delete. */
  readonly sha256: string | undefined;
  readonly size: number;
  /** When the control plane recorded it, in epoch milliseconds. */
  readonly at: number;
  /** The machine it came from; absent for the control plane's own copy. */
  readonly hostId: HostId | undefined;
  /** The thread that wrote it, when exactly one thread of the workspace was on that machine. */
  readonly threadId: ThreadId | undefined;
  /** Both sides had changed the file: this entry is the loser or the winner, the loser first. */
  readonly conflict: boolean;
  /** A machine's delete was refused: this is the file it was given back. */
  readonly refused: boolean;
  /** Whether the store holds the body: never for a delete, and not for a version it couldn't keep. */
  readonly kept: boolean;
  /** The tool that made the change; absent for one the sync or a listing found. */
  readonly cause?: SharedCause;
}

/**
 * The thread a change on `hostId` (absent for the control plane's own machine) is put down to: the
 * workspace's one unfinished thread there, or none when there are several or none.
 */
export const soleThreadOf = (
  threads: ReadonlyArray<Thread>,
  hostId: HostId | undefined,
  workspaceId: WorkspaceId,
): ThreadId | undefined => {
  const there = threads.filter((thread) => {
    if (sharedWorkspaceOf(thread) !== workspaceId || thread.role === "dream") return false;
    if (thread.completedAt !== undefined) return false;
    const checkout = effectiveCheckout(thread);
    return hostId === undefined
      ? isLocalHost(checkout)
      : !isLocalHost(checkout) && hostOf(checkout) === hostId;
  });
  return there.length === 1 ? there[0]!.id : undefined;
};

/** How many of a path's earlier versions a tool's delete names for a round. */
export const SHARED_EARLIER_NAMED = 20;

/** What a tool's delete (`shared_rm`, `shared_archive`) took out of one path. */
export interface SharedToolDelete {
  /** The version it removed: the hash of the last entry with a body before it. */
  readonly removed: string;
  /**
   * The path's versions before that one whose bodies the store holds, the latest
   * `SHARED_EARLIER_NAMED` of them: a copy of one of these is an old copy, and deleting it
   * loses nothing.
   */
  readonly earlier: ReadonlyArray<string>;
}

/** A change to log: everything but its number, which the log gives it. */
export type SharedChange = Omit<SharedVersion, "seq">;

/** The log of what changed in each workspace's shared folder, as the store keeps it. */
export interface SharedLog {
  /**
   * Logs `change` as the workspace's next version and answers its number, or `undefined` when the
   * workspace is gone: nothing is logged for a removed workspace.
   */
  readonly append: (
    workspaceId: WorkspaceId,
    change: SharedChange,
  ) => Effect.Effect<number | undefined, SqlError>;
  /** Marks every entry of `sha256` as kept, once its body is in the store. */
  readonly kept: (workspaceId: WorkspaceId, sha256: string) => Effect.Effect<void, SqlError>;
  /**
   * The hashes no path's latest entry names, kept or not, each with when it was last replaced,
   * oldest first: the bodies the store may drop. A body an archive replaced counts as replaced
   * `archivedLonger` later, so it is kept that much longer and dropped for room after the others.
   */
  readonly earlier: (
    workspaceId: WorkspaceId,
    archivedLonger?: number,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly sha256: string; readonly replaced: number }>,
    SqlError
  >;
  /** Marks every entry of each of `sha256s` as not kept, once the store is to drop its body. */
  readonly dropped: (
    workspaceId: WorkspaceId,
    sha256s: ReadonlyArray<string>,
  ) => Effect.Effect<void, SqlError>;
  /** The hashes with an entry marked kept. */
  readonly claimed: (workspaceId: WorkspaceId) => Effect.Effect<ReadonlyArray<string>, SqlError>;
  /** Each path's latest entry, deletes included. */
  readonly latest: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<Map<string, SharedVersion>, SqlError>;
  /** The workspace's latest version; 0 before any. */
  readonly last: (workspaceId: WorkspaceId) => Effect.Effect<number, SqlError>;
  /** For each path whose latest entry is a tool's delete (`rm`, `archive`), what it removed. */
  readonly tombstones: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<Map<string, SharedToolDelete>, SqlError>;
  /** Each path's latest entry that has a body: what a delete or an archive last replaced. */
  readonly lastBodies: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<Map<string, SharedVersion>, SqlError>;
  /** How many entries with a body each of `paths` has. */
  readonly versionCounts: (
    workspaceId: WorkspaceId,
    paths: ReadonlyArray<string>,
  ) => Effect.Effect<Map<string, number>, SqlError>;
  /** A path's entries, newest first, `limit` of them from `offset`, and how many it has in all. */
  readonly historyPage: (
    workspaceId: WorkspaceId,
    path: string,
    offset: number,
    limit: number,
  ) => Effect.Effect<
    { readonly entries: ReadonlyArray<SharedVersion>; readonly total: number },
    SqlError
  >;
  /** Records that a tool read `path` at `at`. */
  readonly read: (
    workspaceId: WorkspaceId,
    path: string,
    at: number,
  ) => Effect.Effect<void, SqlError>;
  /** When a tool last read each path it has read. */
  readonly reads: (workspaceId: WorkspaceId) => Effect.Effect<Map<string, number>, SqlError>;
  /** A path's entries, oldest first. */
  readonly history: (
    workspaceId: WorkspaceId,
    path: string,
  ) => Effect.Effect<ReadonlyArray<SharedVersion>, SqlError>;
  /** Whether the workspace is still there to log for. */
  readonly alive: (workspaceId: WorkspaceId) => Effect.Effect<boolean, SqlError>;
  /** The workspaces with entries, removed ones too. */
  readonly workspaces: Effect.Effect<ReadonlyArray<WorkspaceId>, SqlError>;
  /** The workspaces there are that have no entry. */
  readonly unlogged: Effect.Effect<ReadonlyArray<WorkspaceId>, SqlError>;
  /** The entries after version `seq`, oldest first, at most `limit`. */
  readonly after: (
    workspaceId: WorkspaceId,
    seq: number,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<SharedVersion>, SqlError>;
  /** The hashes with an entry marked kept and their sizes, those a file has now first. */
  readonly keptBodies: (
    workspaceId: WorkspaceId,
  ) => Effect.Effect<ReadonlyArray<{ readonly sha256: string; readonly size: number }>, SqlError>;
  /** Changes whenever an entry is added, or a body is kept or dropped. */
  readonly mark: (workspaceId: WorkspaceId) => Effect.Effect<string, SqlError>;
  /** Puts `versions` in place of every entry after `after`, numbers included. */
  readonly bringBack: (
    workspaceId: WorkspaceId,
    after: number,
    versions: ReadonlyArray<SharedVersion>,
  ) => Effect.Effect<void, SqlError>;
  /** Runs `effect` as one write that has survived a power loss once it returns. Not to be nested. */
  readonly durably: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E | SqlError, R>;
}
