import type { HostUnavailable, ThreadId } from "@gram/contracts";
import type { HostCheckpoint } from "@gram/contracts/host";
import { HostFailed } from "@gram/contracts/host";
import {
  checkpointFacts,
  Proc,
  type ProcShape,
  pruneCheckpoints,
  resolveCheckpoint,
  restoreFiles,
  snapshotCheckpoint,
} from "@gram/git";
import * as Effect from "effect/Effect";

/**
 * Checkpoints of a checkout's files, taken and put back by the machine it is on: git writes them
 * into the checkout's own repository there, so every worktree of that repository can be given one.
 */
export interface HostCheckpoints<E = HostFailed> {
  /**
   * Saves the files of the checkout at `path` as `id` of the thread (`refs/gram/checkpoints`), or
   * nothing at all once `withinMs` have passed.
   */
  readonly save: (
    path: string,
    threadId: ThreadId,
    id: string,
    withinMs: number,
  ) => Effect.Effect<void, E>;
  /** What was saved as `id`, seen from the checkout at `path`; undefined when nothing was. */
  readonly find: (
    path: string,
    threadId: ThreadId,
    id: string,
  ) => Effect.Effect<HostCheckpoint | undefined, E>;
  /** Puts the files at `path` back to a saved commit; files git ignores are left as they are. */
  readonly restore: (path: string, commit: string) => Effect.Effect<void, E>;
  /** Drops every checkpoint of the thread in the repository of `path`. */
  readonly prune: (path: string, threadId: ThreadId) => Effect.Effect<void, E>;
}

export const checkpointsOn = (proc: ProcShape): HostCheckpoints => {
  const on = <A, E extends { readonly message: string }>(work: Effect.Effect<A, E, Proc>) =>
    work.pipe(
      Effect.provideService(Proc, proc),
      Effect.mapError((error) => new HostFailed({ message: error.message.slice(0, 2_000) })),
    );
  return {
    save: (path, threadId, id, withinMs) =>
      on(Effect.asVoid(snapshotCheckpoint(path, threadId, id)).pipe(Effect.timeout(withinMs))),
    find: (path, threadId, id) =>
      on(
        Effect.gen(function* () {
          const commit = yield* resolveCheckpoint(path, threadId, id);
          if (commit === undefined) return undefined;
          return { commit, ...(yield* checkpointFacts(path, commit)) };
        }),
      ),
    restore: (path, commit) => on(restoreFiles(path, commit)),
    prune: (path, threadId) => on(Effect.asVoid(pruneCheckpoints(path, threadId))),
  };
};

const none = new HostFailed({ message: "This host saves no checkpoints." });

interface AtPath {
  readonly path: string;
  readonly threadId: ThreadId;
}
interface SavedAs extends AtPath {
  readonly id: string;
}
interface Save extends SavedAs {
  readonly withinMs: number;
}
interface Restore {
  readonly path: string;
  readonly commit: string;
}

export const checkpointsServed = (
  checkpoints: HostCheckpoints | undefined,
  gated: <A>(run: Effect.Effect<A, HostFailed>) => Effect.Effect<A, HostFailed>,
) => ({
  "host.checkpoints.save": ({ path, threadId, id, withinMs }: Save) =>
    checkpoints?.save(path, threadId, id, withinMs) ?? Effect.fail(none),
  "host.checkpoints.find": ({ path, threadId, id }: SavedAs) =>
    (checkpoints?.find(path, threadId, id) ?? Effect.fail(none)).pipe(
      Effect.map((found) => (found === undefined ? {} : { found })),
    ),
  "host.checkpoints.restore": ({ path, commit }: Restore) =>
    gated(checkpoints?.restore(path, commit) ?? Effect.fail(none)),
  "host.checkpoints.prune": ({ path, threadId }: AtPath) =>
    checkpoints?.prune(path, threadId) ?? Effect.void,
});

export const checkpointCalls = <E>(
  client: {
    "host.checkpoints.save": (request: Save) => Effect.Effect<void, E>;
    "host.checkpoints.find": (
      request: SavedAs,
    ) => Effect.Effect<{ readonly found?: HostCheckpoint }, E>;
    "host.checkpoints.restore": (request: Restore) => Effect.Effect<void, E>;
    "host.checkpoints.prune": (request: AtPath) => Effect.Effect<void, E>;
  },
  through: <A>(call: Effect.Effect<A, E>) => Effect.Effect<A, HostUnavailable | HostFailed>,
): HostCheckpoints<HostFailed | HostUnavailable> => ({
  save: (path, threadId, id, withinMs) =>
    through(client["host.checkpoints.save"]({ path, threadId, id, withinMs })),
  find: (path, threadId, id) =>
    through(client["host.checkpoints.find"]({ path, threadId, id })).pipe(
      Effect.map(({ found }) => found),
    ),
  restore: (path, commit) => through(client["host.checkpoints.restore"]({ path, commit })),
  prune: (path, threadId) => through(client["host.checkpoints.prune"]({ path, threadId })),
});
