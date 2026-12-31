import {
  effectiveCheckout,
  type HostId,
  hostOf,
  isLocalHost,
  type Thread,
  type WorkspaceId,
} from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  SHARED_FILE_MAX_BYTES,
  SHARED_FILES_MAX,
  type SharedListing,
} from "@gram/contracts/server";
import { isStrictlyInside } from "@gram/git";
import * as Effect from "effect/Effect";
import { isAbsolute, join, relative } from "node:path";
import { expandHome } from "../fs/folders.ts";
import type { SharedLogCount } from "./shared-store.ts";
import { standingFor } from "./stand-in.ts";
import type { SharedRound } from "./sync.ts";
import type { SharedTree } from "./tree.ts";
import { sharedWorkspaceOf } from "./shared-workspace.ts";

/** A thread's shared folder on this machine and on the thread's own. */
export interface SharedPlaces {
  readonly here: string;
  readonly there: string | undefined;
  readonly inStep: Effect.Effect<void>;
}

/** `path`, when it names the thread's shared folder on its own machine, as this machine has it. */
export const sharedHere = (path: string, shared: SharedPlaces | undefined): string | undefined => {
  if (shared === undefined) return undefined;
  const expanded = expandHome(path.trim());
  if (!isAbsolute(expanded)) return undefined;
  if (expanded === shared.here || isStrictlyInside(shared.here, expanded)) return expanded;
  if (shared.there === undefined) return undefined;
  if (expanded === shared.there) return shared.here;
  return isStrictlyInside(shared.there, expanded)
    ? join(shared.here, relative(shared.there, expanded))
    : undefined;
};

/** The state of a thread's copy of its shared folder, as `SharedFoldersShape.statusOf` answers. */
export interface SharedStatus {
  /** Files and bytes in the control plane's copy, as last listed. */
  readonly files: number;
  readonly bytes: number;
  /** The machine the thread runs on, when it isn't this one. */
  readonly hostId?: HostId;
  /** When the machine's last round ended; absent before one has since this server started. */
  readonly checkedAt?: number;
  /** Of `files`, how many the machine holds as the control plane does. */
  readonly arrived?: number;
  /** Copies the control plane still owes the machine. */
  readonly owedDown?: number;
  /** The machine's files the control plane still lacks; absent when its listing was cut off. */
  readonly owedUp?: number;
  /** The first of those, by path. */
  readonly unsent: ReadonlyArray<string>;
  /** When the two copies were last fully in step: nothing owed either way, nothing cut off. */
  readonly inStepAt?: number;
  /** The limits a copy is at: the files a workspace carries, the bytes a copy takes in. */
  readonly atLimit: ReadonlyArray<"files" | "bytes">;
  /** Whether the last round refused deletes and copied the files back instead. */
  readonly refused: boolean;
  /**
   * The copy's position in the folder's log of changes: the latest version the last round that left
   * both copies fully in step knew the machine held every path's latest of (it may hold newer, when
   * others logged during that round), the control plane's own copy being at every version. Absent
   * on a machine before a round has brought it fully in step, or when the log can't be read.
   */
  readonly version?: number;
  /** The folder's latest version, of which `version` is one; absent when the log can't be read. */
  readonly versions?: number;
  /**
   * Of `files`, how many the machine holds as a stand-in (`<name>.gram-remote`) rather than the
   * file: a lazy machine's, fetched with `shared_get`. Absent for the control plane's own copy.
   */
  readonly standIns?: number;
}

/** Where one file stands for a thread, as `SharedFoldersShape.arrival` answers. */
export interface SharedArrival {
  /** The file's hash in the control plane's copy; absent while it isn't there. */
  readonly sha256?: string;
  /** For a thread on another machine, whether its mirror holds the file at that hash, asked now. */
  readonly there?: boolean;
  /** Why the sync never carries the file, when it doesn't. */
  readonly held?: string;
}

/** What the last round with a machine found, by `keyOf`: its status, and what the two agreed. */
export type SharedRoundsSeen = Map<
  string,
  Omit<SharedStatus, "hostId"> & {
    readonly agreed: Readonly<Record<string, string>>;
    /** The paths the machine holds as stand-ins, not as the file. */
    readonly remote: ReadonlySet<string>;
    /** The paths the machine holds as files. */
    readonly here: ReadonlySet<string>;
    /** What the machine's own listing held back: names a round never carries from there. */
    readonly heldThere: ReadonlySet<string>;
    /** The disk the machine's copy was on (`HostHello.diskId`), when it says. */
    readonly disk?: string | undefined;
    /** The machine's copy the round compared, by its listing's `mirror`. */
    readonly mirror?: string | undefined;
  }
>;

/** One machine and workspace's key in `SharedRoundsSeen`, and in the service's other maps. */
export const keyOf = (hostId: HostId, workspaceId: WorkspaceId) => `${hostId}\u0000${workspaceId}`;

/** What each side of a round showed: its listing, and whether a write was refused for room. */
export interface SharedSideSeen {
  readonly listing?: SharedListing;
  readonly full: boolean;
}

/**
 * What the last round found, if the machine is still on the disk it found it on: a machine back on
 * another one holds nothing of it, whatever the round before said.
 */
export const seenOn = (seen: SharedRoundsSeen, key: string, disk: string | undefined) => {
  const last = seen.get(key);
  return last?.disk === disk ? last : undefined;
};

/** Keeps what a round found in `seen`, for `statusOf` and `arrival`. */
export const rememberRound = (
  seen: SharedRoundsSeen,
  key: string,
  done: SharedRound,
  server: SharedSideSeen,
  host: SharedSideSeen,
  ended: number,
  count?: SharedLogCount,
  disk?: string,
) => {
  const before = seenOn(seen, key, disk);
  const last = before?.mirror === done.base.host ? before : undefined;
  const listed = server.listing;
  const complete = listed?.complete === true && host.listing?.complete === true;
  const atLimit: Array<"files" | "bytes"> = [];
  if (!complete || (listed?.entries.length ?? 0) >= SHARED_FILES_MAX) atLimit.push("files");
  if (server.full || host.full) atLimit.push("bytes");
  const inStep = complete && done.left === 0 && done.deferred === 0;
  const inStepAt = inStep ? ended : last?.inStepAt;
  const version =
    inStep && count !== undefined
      ? count.after - count.before === count.mine
        ? count.after
        : count.before
      : last?.version;
  seen.set(key, {
    files: listed?.entries.length ?? 0,
    bytes: listed?.entries.reduce((sum, entry) => sum + entry.size, 0) ?? 0,
    checkedAt: ended,
    owedDown: done.owedDown,
    ...(done.unsent === undefined ? {} : { owedUp: done.unsent }),
    unsent: done.unsentPaths,
    ...(inStepAt === undefined ? {} : { inStepAt }),
    atLimit,
    refused: done.refused.length > 0,
    ...(version === undefined ? {} : { version }),
    agreed: done.base.files,
    remote: new Set(done.remote),
    here: new Set(done.here),
    heldThere: new Set(host.listing?.held ?? []),
    standIns: done.remote.length,
    disk,
    mirror: done.base.host,
  });
};

const workspaceOf = (thread: Thread) =>
  thread.role === "dream" ? undefined : sharedWorkspaceOf(thread);

const mib = (bytes: number) => Math.round(bytes / 2 ** 20).toLocaleString("en-US");

/** `statusOf` and `arrival` over the control plane's trees and what rounds have seen. */
export const copyStatus = (
  treeOf: (workspaceId: WorkspaceId) => Effect.Effect<SharedTree, unknown>,
  seen: SharedRoundsSeen,
  versionsOf: (workspaceId: WorkspaceId) => Effect.Effect<number | undefined>,
  machine: {
    readonly disk: (hostId: HostId) => string | undefined;
    /** The hash of the file the machine has at `path` now; `undefined` when it has none or can't say. */
    readonly holds: (
      hostId: HostId,
      workspaceId: WorkspaceId,
      path: string,
    ) => Effect.Effect<string | undefined>;
  },
) => {
  const listedHere = (workspaceId: WorkspaceId) =>
    Effect.gen(function* () {
      const listing = yield* (yield* treeOf(workspaceId)).list;
      const files = listing.entries.length;
      return {
        files,
        bytes: listing.entries.reduce((sum, entry) => sum + entry.size, 0),
        atLimit: !listing.complete || files >= SHARED_FILES_MAX ? ["files" as const] : [],
        unsent: [],
        refused: false,
      } satisfies SharedStatus;
    });

  const statusOf = (thread: Thread): Effect.Effect<SharedStatus | undefined> =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined) return undefined;
      const checkout = effectiveCheckout(thread);
      const versions = yield* versionsOf(workspaceId);
      const of = versions === undefined ? {} : { versions };
      if (isLocalHost(checkout))
        return {
          ...(yield* listedHere(workspaceId)),
          ...of,
          ...(versions === undefined ? {} : { version: versions }),
        };
      const hostId = hostOf(checkout);
      const last = seenOn(seen, keyOf(hostId, workspaceId), machine.disk(hostId));
      if (last === undefined) return { ...(yield* listedHere(workspaceId)), hostId, ...of };
      const {
        agreed: _agreed,
        remote: _remote,
        here: _here,
        heldThere: _held,
        disk: _disk,
        mirror: _mirror,
        ...status
      } = last;
      return {
        ...status,
        hostId,
        arrived: Math.max(0, last.files - (last.owedDown ?? 0) - last.remote.size),
        ...of,
      };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("shared folder: couldn't tell its state").pipe(
          Effect.annotateLogs({ threadId: thread.id, cause: String(cause) }),
          Effect.as(undefined),
        ),
      ),
    );

  const arrival = (thread: Thread, path: string): Effect.Effect<SharedArrival | undefined> =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined) return undefined;
      if (!isSharedPath(path))
        return { held: "Gram never carries this name: a link, .git, HEAD or a .gram- name" };
      if (standingFor(path) !== undefined)
        return {
          held: "a name ending in .gram-remote is a stand-in's, for a file a machine doesn't hold, so it is never carried",
        };
      if (isSharedHeldName(path))
        return {
          held: "the name may hold a secret or has a part that starts with a dot, so it stays on the machine where it was written",
        };
      const tree = yield* treeOf(workspaceId);
      const part = yield* tree.read(path, 0, 0).pipe(Effect.option);
      const checkout = effectiveCheckout(thread);
      const remote = !isLocalHost(checkout);
      if (part._tag === "None") return remote ? { there: false } : {};
      const { sha256, size } = part.value;
      if (size > SHARED_FILE_MAX_BYTES)
        return {
          sha256,
          held: `it is over ${mib(SHARED_FILE_MAX_BYTES)} MiB, so it stays on the machine where it was written`,
        };
      if (!remote) return { sha256 };
      const hostId = hostOf(checkout);
      const last = seenOn(seen, keyOf(hostId, workspaceId), machine.disk(hostId));
      if (last?.heldThere.has(path) === true)
        return {
          sha256,
          held: "the machine's copy holds this path back: something that isn't a plain file is there, or a stand-in couldn't be put back, so nothing is fetched over it",
        };
      const agreed = last?.agreed[path] === sha256 && last.here.has(path);
      return {
        sha256,
        there: agreed && (yield* machine.holds(hostId, workspaceId, path)) === sha256,
      };
    }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));

  const filesUnder = (
    thread: Thread,
    prefix: string,
  ): Effect.Effect<ReadonlyArray<string> | undefined> =>
    Effect.gen(function* () {
      const workspaceId = workspaceOf(thread);
      if (workspaceId === undefined) return undefined;
      const listing = yield* (yield* treeOf(workspaceId)).list;
      const parts = prefix === "" ? [] : prefix.split("/");
      return listing.entries
        .map((entry) => entry.path)
        .filter((path) => {
          const of = path.split("/");
          return of.length > parts.length && parts.every((part, at) => of[at] === part);
        })
        .toSorted();
    }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));

  return { statusOf, arrival, filesUnder };
};

const NAMED_IN_REPORT = 10;

/**
 * Before a worker on another machine reports: brings that machine's mirror in step (at most
 * `SHARED_ROUND_WAIT`), then says which files written there still haven't reached the control
 * plane, in a line for the report; `undefined` when none are waiting, or the thread is on this
 * machine or has no folder.
 */
export const unarrivedFiles = (
  folders: {
    readonly placesOf: (thread: Thread) => Effect.Effect<SharedPlaces | undefined>;
    readonly statusOf: (thread: Thread) => Effect.Effect<SharedStatus | undefined>;
  },
  thread: Thread,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    if (isLocalHost(effectiveCheckout(thread))) return undefined;
    const places = yield* folders.placesOf(thread);
    if (places?.there === undefined) return undefined;
    yield* places.inStep;
    const status = yield* folders.statusOf(thread);
    if (status === undefined) return undefined;
    if (status.checkedAt === undefined)
      return "the worker's machine hasn't finished a round with the control plane, so files it wrote to the shared folder may not have arrived yet.";
    if (status.owedUp === undefined)
      return "the worker's copy is past the shared folder's file limit, so some files it wrote there may never arrive.";
    if (status.owedUp === 0) return undefined;
    const named = status.unsent.slice(0, NAMED_IN_REPORT).map((path) => `<shared>/${path}`);
    const more = status.owedUp - named.length;
    return `${status.owedUp.toLocaleString("en-US")} ${status.owedUp === 1 ? "file" : "files"} the worker wrote to the shared folder hadn't reached the control plane yet: ${named.join(", ")}${more > 0 ? ` and ${more.toLocaleString("en-US")} more` : ""}. They follow while its machine is connected; \`shared_get\` waits for them.`;
  });

/** The folder a thread's session is given, for its note. */
export const sessionFolder = (
  folders:
    | { readonly forSession: (thread: Thread) => Effect.Effect<string | undefined> }
    | undefined,
  thread: Thread,
) =>
  folders === undefined
    ? Effect.succeed(undefined)
    : folders
        .forSession(thread)
        .pipe(
          Effect.map((path) =>
            path === undefined
              ? undefined
              : { path, onMachine: !isLocalHost(effectiveCheckout(thread)) },
          ),
        );
