import type { WorkspaceId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { SHARED_FILE_MAX_BYTES } from "@gram/contracts/server";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { SharedChange, SharedLog, SharedVersion } from "./shared-log.ts";
import type { StoreBodies } from "./store-bodies.ts";
import type { storeSweep } from "./store-sweep.ts";
import { hashFile, type SharedDisplaced, type SharedTree } from "./tree.ts";

/** Why a tool's call on the shared folder wasn't answered, said to the agent that asked. */
export class SharedRefused extends Data.TaggedError("SharedRefused")<{
  readonly message: string;
}> {}

/** When the store last listed the folder to log what changed there, and whether all of it. */
export interface SharedListed {
  /** When that listing began: a change after it may not be logged yet. */
  readonly at?: number;
  /** Whether it covered the whole folder; `false` when it was cut off at a limit or failed. */
  readonly complete: boolean;
}

/**
 * What a tool sees inside the workspace's one store worker, where nothing else the store does (a
 * change logged, a body kept or dropped) runs meanwhile.
 */
export interface SharedStoreAccess {
  readonly tree: SharedTree;
  readonly log: SharedLog;
  /** Each path's latest entry, as the log has it now. */
  readonly latest: ReadonlyMap<string, SharedVersion>;
  /** The listing the log is in step with. */
  readonly listed: SharedListed;
  /** Whether the store holds `sha256`'s body. */
  readonly hasBody: (sha256: string) => Effect.Effect<boolean>;
}

/**
 * What a tool that writes sees: the same, once a listing has logged whatever the folder holds
 * that the log didn't, with how to keep bodies and log what it did.
 */
export interface SharedStoreChanging extends SharedStoreAccess {
  readonly writes: SharedStoreWrites;
}

/** What became of a body a tool asked the store to keep: `kept` also when it was there already. */
export type SharedKept = "kept" | "full" | "changed" | "failed";

/**
 * What a tool that writes sees besides: how to keep bodies, and to log what it did. Every hash it
 * names here is held against the store's sweeps until its call ends, so nothing it has kept or is
 * about to put back is dropped to make room meanwhile.
 */
export interface SharedStoreWrites {
  /**
   * A file holding `sha256`'s bytes, to put back at `path`: the store's body, hashed before it is
   * trusted; or, when the store has dropped it, a private copy of a file the folder's trash holds
   * for that path that hashes to it, which takes no room in the store. `done` lets a copy go.
   */
  readonly source: (
    path: string,
    sha256: string,
  ) => Effect.Effect<{ readonly file: string; readonly done: Effect.Effect<void> } | undefined>;
  /**
   * Puts the body of the file at `path`, which must hash to `sha256` now, in the store, flushed
   * to disk before it answers `kept`.
   */
  readonly keepFrom: (sha256: string, path: string) => Effect.Effect<SharedKept>;
  /**
   * Puts a file a step left in the folder's trash in the store under the hash its bytes have,
   * read only through the tree's confined copy. Answers that hash and size, when it could be
   * read, and whether the store now holds it.
   */
  readonly keepLeft: (
    left: SharedDisplaced,
  ) => Effect.Effect<
    { readonly sha256: string; readonly size: number; readonly kept: boolean } | undefined
  >;
  /**
   * Logs `changes`, each the latest entry for its path, in one commit that is on disk before it
   * answers; `false`, with nothing logged, once the workspace is gone.
   */
  readonly append: (changes: ReadonlyArray<SharedChange>) => Effect.Effect<boolean, unknown>;
}

/**
 * `SharedStoreWrites` for one call on one workspace, over `latest`, which its appends keep
 * current. `hold` holds hashes against sweeps until the call ends; `durably` commits to disk.
 */
export const storeWrites = (deps: {
  readonly workspaceId: WorkspaceId;
  readonly tree: SharedTree;
  readonly latest: Map<string, SharedVersion>;
  readonly log: SharedLog;
  readonly bodies: StoreBodies;
  readonly sweep: ReturnType<typeof storeSweep>;
  readonly hold: (sha256s: ReadonlyArray<string>) => void;
  readonly durably: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, unknown>;
}): SharedStoreWrites => {
  const { workspaceId, log, bodies } = deps;
  const roomFor = deps.sweep.roomFor(workspaceId);
  const markKept = (sha256: string) => (done: string) =>
    done === "kept" ? log.kept(workspaceId, sha256) : Effect.void;
  const copyOf = (trash: string) =>
    Effect.gen(function* () {
      const into = yield* Effect.promise(() => bodies.stagedFor(workspaceId));
      const drop = Effect.promise(() => rm(into, { force: true }).catch(() => undefined));
      const copied = yield* deps.tree
        .snapshot(trash, into, (size) => size <= SHARED_FILE_MAX_BYTES)
        .pipe(Effect.catchCause(() => Effect.succeed("gone" as const)));
      const sha256 =
        typeof copied === "number"
          ? yield* Effect.promise(() => hashFile(into).catch(() => undefined))
          : undefined;
      if (typeof copied !== "number" || sha256 === undefined) {
        yield* drop;
        return undefined;
      }
      return { into, sha256, size: copied, drop };
    });
  return {
    source: (path, sha256) =>
      Effect.gen(function* () {
        deps.hold([sha256]);
        const sound = yield* Effect.promise(() =>
          bodies.holdsSound(workspaceId, sha256).catch(() => false),
        );
        if (sound)
          return {
            file: join(bodies.folderOf(workspaceId), "objects", sha256),
            done: Effect.void,
          };
        const index = yield* deps.tree.trashed.pipe(
          Effect.catchCause(() => Effect.succeed(new Map<string, ReadonlyArray<string>>())),
        );
        for (const trash of index.get(path) ?? []) {
          const copy = yield* copyOf(trash);
          if (copy?.sha256 === sha256) return { file: copy.into, done: copy.drop };
          if (copy !== undefined) yield* copy.drop;
        }
        return undefined;
      }),
    keepFrom: (sha256, path) =>
      Effect.suspend(() => {
        deps.hold([sha256]);
        return bodies.keep(workspaceId, sha256, { copy: path, tree: deps.tree }, roomFor);
      }).pipe(
        Effect.tap(markKept(sha256)),
        Effect.map((done): SharedKept => (done === "had" ? "kept" : done)),
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: the store couldn't keep a body").pipe(
            Effect.annotateLogs({ workspaceId, path, cause: String(cause) }),
            Effect.as("failed" as const),
          ),
        ),
      ),
    keepLeft: (left) =>
      Effect.gen(function* () {
        const copy = yield* copyOf(left.at);
        if (copy === undefined) return undefined;
        deps.hold([copy.sha256]);
        const done = yield* bodies
          .keep(workspaceId, copy.sha256, { take: copy.into }, roomFor)
          .pipe(Effect.catchCause(() => Effect.succeed("failed" as const)));
        yield* markKept(copy.sha256)(done);
        return { sha256: copy.sha256, size: copy.size, kept: done === "kept" || done === "had" };
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: the store couldn't read a file in the trash").pipe(
            Effect.annotateLogs({ workspaceId, cause: String(cause) }),
            Effect.as(undefined),
          ),
        ),
      ),
    append: (changes) =>
      deps
        .durably(
          Effect.forEach(changes, (change) =>
            log.append(workspaceId, change).pipe(Effect.map((seq) => ({ change, seq }))),
          ),
        )
        .pipe(
          Effect.map((logged) => {
            for (const { change, seq } of logged)
              if (seq !== undefined) deps.latest.set(change.path, { ...change, seq });
            return logged.every(({ seq }) => seq !== undefined);
          }),
        ),
  };
};

/**
 * Makes `remembered` the log's latest entries, `logged`, in place, so what holds it never sees it
 * half made: a tool reads the log itself, not what the worker remembers of it.
 */
export const asLogged = (
  remembered: Map<string, SharedVersion>,
  logged: ReadonlyMap<string, SharedVersion>,
) => {
  remembered.clear();
  for (const [path, version] of logged) remembered.set(path, version);
};

const busy = new SharedRefused({
  message:
    "The shared folder's log isn't answering here just now (it is starting or behind); try again in a minute.",
});

const failed = new SharedRefused({
  message: "The shared folder couldn't answer that; the app's log says why.",
});

/**
 * `SharedStore.act`: queues a task for the workspace's store worker (`offer`, refused when there is
 * none or its queue is full), which reads the log as it is now (`inStep`, `undefined` once the
 * workspace is gone) and runs the call; it never writes. A task the worker drops or is stopped in fails
 * as busy, so a caller never waits for nothing.
 */
export const storeActs =
  <Access = SharedStoreAccess>(deps: {
    readonly offer: (
      workspaceId: WorkspaceId,
      task: (tree: SharedTree) => Effect.Effect<void>,
      giveUp: () => void,
    ) => boolean;
    readonly inStep: (
      workspaceId: WorkspaceId,
      tree: SharedTree,
    ) => Effect.Effect<Access | undefined, unknown>;
    /** Run once the call has ended, however it ended. */
    readonly after?: (workspaceId: WorkspaceId) => void;
  }) =>
  <A>(
    workspaceId: WorkspaceId,
    use: (access: Access) => Effect.Effect<A, SharedRefused>,
  ): Effect.Effect<A, SharedRefused> =>
    Effect.suspend(() => {
      const done = Deferred.makeUnsafe<A, SharedRefused>();
      const giveUp = () => {
        Deferred.doneUnsafe(done, Effect.fail(busy));
      };
      const task = (tree: SharedTree) =>
        Effect.gen(function* () {
          const access = yield* deps.inStep(workspaceId, tree);
          if (access === undefined) return yield* busy;
          return yield* use(access);
        }).pipe(
          Effect.catchCause((cause) => {
            const error = Cause.findErrorOption(cause);
            if (Option.isSome(error) && error.value instanceof SharedRefused)
              return Effect.fail(error.value);
            return Effect.logWarning("shared folder: a tool's call failed").pipe(
              Effect.annotateLogs({ workspaceId, cause: String(cause) }),
              Effect.andThen(Effect.fail(failed)),
            );
          }),
          Effect.ensuring(Effect.sync(() => deps.after?.(workspaceId))),
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(done, exit)),
          Effect.ensuring(Effect.sync(giveUp)),
          Effect.asVoid,
        );
      if (!deps.offer(workspaceId, task, giveUp)) return Effect.fail(busy);
      return Deferred.await(done);
    });
