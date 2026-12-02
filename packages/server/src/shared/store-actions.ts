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
import { hashFile, type SharedTree } from "./tree.ts";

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

/** What a tool that writes sees besides: how to keep bodies, and to log what it did. */
export interface SharedStoreWrites {
  /** Where the store holds `sha256`'s body, if it does. */
  readonly bodyOf: (sha256: string) => Effect.Effect<string | undefined>;
  /**
   * Puts the body of the file at `path`, which must hash to `sha256` now, in the store, making
   * room without dropping `spare`; answers whether the store holds it.
   */
  readonly keepFrom: (
    sha256: string,
    path: string,
    spare: ReadonlyArray<string>,
  ) => Effect.Effect<boolean>;
  /**
   * Puts a file in the folder's trash in the store under the hash its bytes have, read only
   * through the tree's confined copy, making room without dropping `spare`; only if it hashes to
   * `only`, when given. Answers its hash and size, when it could be read, and whether the store now
   * holds it.
   */
  readonly keepTrashed: (
    trash: string,
    spare: ReadonlyArray<string>,
    only?: string,
  ) => Effect.Effect<
    { readonly sha256: string; readonly size: number; readonly kept: boolean } | undefined
  >;
  /** Logs `change`, as the latest entry for its path; `undefined` once the workspace is gone. */
  readonly append: (change: SharedChange) => Effect.Effect<number | undefined, unknown>;
}

/** `SharedStoreWrites` for one workspace, over `latest`, which its appends keep current. */
export const storeWrites = (deps: {
  readonly workspaceId: WorkspaceId;
  readonly tree: SharedTree;
  readonly latest: Map<string, SharedVersion>;
  readonly log: SharedLog;
  readonly bodies: StoreBodies;
  readonly sweep: ReturnType<typeof storeSweep>;
  readonly hasBody: (sha256: string) => Effect.Effect<boolean>;
}): SharedStoreWrites => {
  const { workspaceId, log, bodies } = deps;
  const markKept = (sha256: string) => (done: string) =>
    done === "kept" ? log.kept(workspaceId, sha256) : Effect.void;
  return {
    bodyOf: (sha256) =>
      deps
        .hasBody(sha256)
        .pipe(
          Effect.map((has) =>
            has ? join(bodies.folderOf(workspaceId), "objects", sha256) : undefined,
          ),
        ),
    keepFrom: (sha256, path, spare) =>
      bodies
        .keep(
          workspaceId,
          sha256,
          { copy: path, tree: deps.tree },
          deps.sweep.roomFor(workspaceId, [sha256, ...spare]),
        )
        .pipe(
          Effect.tap(markKept(sha256)),
          Effect.map((done) => done === "kept" || done === "had"),
          Effect.catchCause((cause) =>
            Effect.logWarning("shared folder: the store couldn't keep a body").pipe(
              Effect.annotateLogs({ workspaceId, path, cause: String(cause) }),
              Effect.as(false),
            ),
          ),
        ),
    keepTrashed: (trash, spare, only) =>
      Effect.gen(function* () {
        const into = yield* Effect.promise(() => bodies.stagedFor(workspaceId));
        const copied = yield* deps.tree
          .snapshot(trash, into, (size) => size <= SHARED_FILE_MAX_BYTES)
          .pipe(Effect.catchCause(() => Effect.succeed("gone" as const)));
        if (typeof copied !== "number") return undefined;
        const sha256 = yield* Effect.tryPromise(() => hashFile(into)).pipe(
          Effect.tapError(() => Effect.promise(() => rm(into, { force: true }))),
        );
        if (only !== undefined && sha256 !== only) {
          yield* Effect.promise(() => rm(into, { force: true }));
          return { sha256, size: copied, kept: false };
        }
        const done = yield* bodies
          .keep(
            workspaceId,
            sha256,
            { take: into },
            deps.sweep.roomFor(workspaceId, [sha256, ...spare]),
          )
          .pipe(Effect.catchCause(() => Effect.succeed("failed" as const)));
        yield* markKept(sha256)(done);
        return { sha256, size: copied, kept: done === "kept" || done === "had" };
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("shared folder: the store couldn't read a file in the trash").pipe(
            Effect.annotateLogs({ workspaceId, cause: String(cause) }),
            Effect.as(undefined),
          ),
        ),
      ),
    append: (change) =>
      log.append(workspaceId, change).pipe(
        Effect.tap((seq) =>
          Effect.sync(() => {
            if (seq !== undefined) deps.latest.set(change.path, { ...change, seq });
          }),
        ),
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
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(done, exit)),
          Effect.ensuring(Effect.sync(giveUp)),
          Effect.asVoid,
        );
      if (!deps.offer(workspaceId, task, giveUp)) return Effect.fail(busy);
      return Deferred.await(done);
    });
