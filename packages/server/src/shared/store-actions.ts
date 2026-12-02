import type { WorkspaceId } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SharedLog, SharedVersion } from "./shared-log.ts";
import type { SharedTree } from "./tree.ts";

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
  (deps: {
    readonly offer: (
      workspaceId: WorkspaceId,
      task: (tree: SharedTree) => Effect.Effect<void>,
      giveUp: () => void,
    ) => boolean;
    readonly inStep: (
      workspaceId: WorkspaceId,
      tree: SharedTree,
    ) => Effect.Effect<SharedStoreAccess | undefined, unknown>;
  }) =>
  <A>(
    workspaceId: WorkspaceId,
    use: (access: SharedStoreAccess) => Effect.Effect<A, SharedRefused>,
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
