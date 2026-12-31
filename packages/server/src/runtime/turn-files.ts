import { type Checkout, GitError, hostOf, type HostId, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { endCheckpointId } from "../git/turn-hooks.ts";
import type { WorkerHostsShape } from "../host/worker-host.ts";

export { endCheckpointId };

type Hosts = Pick<WorkerHostsShape, "get">;

const CHECKPOINT_WAIT_MS = 30_000;
const MACHINE_GIVES_UP_EARLIER_MS = 500;

/** A checkout's files as saved around a turn, and the commit its branch was at then. */
export interface SavedFiles {
  readonly checkout: Checkout;
  readonly commit: string;
  readonly head: string;
  /** A repository of its own was inside, whose files a checkpoint doesn't hold. */
  readonly incomplete: boolean;
}

const checkpointsOf = (hosts: Hosts, id: HostId) =>
  hosts.get(id).pipe(Effect.map((host) => host.checkpoints));

/**
 * Saves the files of each checkout as `id` of the thread, on the machine it is on. Whether all of
 * them were: a folder with no repository, and a machine whose host is too old, have none.
 */
export const saveCheckpoints = (
  hosts: Hosts,
  threadId: ThreadId,
  id: string,
  checkouts: ReadonlyArray<Checkout>,
  withinMs: number = CHECKPOINT_WAIT_MS,
): Effect.Effect<boolean> =>
  Effect.forEach(
    checkouts,
    (checkout) =>
      Effect.gen(function* () {
        const checkpoints = yield* checkpointsOf(hosts, hostOf(checkout));
        if (checkpoints === undefined) return false;
        yield* checkpoints
          .save(checkout.path, threadId, id, Math.max(1, withinMs - MACHINE_GIVES_UP_EARLIER_MS))
          .pipe(Effect.timeout(withinMs));
        return true;
      }).pipe(
        Effect.catch((error) =>
          Effect.logDebug("no checkpoint for a thread's checkout").pipe(
            Effect.annotateLogs({
              threadId,
              checkpoint: id,
              path: checkout.path,
              reason: String(error),
            }),
            Effect.as(false),
          ),
        ),
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((saved) => saved.every((each) => each)));

/** What was saved as `id` for every one of the checkouts, or undefined where any has none. */
export const findCheckpoints = (
  hosts: Hosts,
  threadId: ThreadId,
  id: string,
  checkouts: ReadonlyArray<Checkout>,
): Effect.Effect<ReadonlyArray<SavedFiles> | undefined> =>
  Effect.forEach(checkouts, (checkout) =>
    Effect.gen(function* () {
      const checkpoints = yield* checkpointsOf(hosts, hostOf(checkout));
      const found = yield* (
        checkpoints?.find(checkout.path, threadId, id) ?? Effect.succeed(undefined)
      ).pipe(Effect.timeout(CHECKPOINT_WAIT_MS));
      return found?.head === undefined
        ? undefined
        : {
            checkout,
            commit: found.commit,
            head: found.head,
            incomplete: found.incomplete === true,
          };
    }).pipe(Effect.orElseSucceed(() => undefined)),
  ).pipe(
    Effect.map((found) => {
      const all = found.filter((each) => each !== undefined);
      return all.length === checkouts.length ? all : undefined;
    }),
  );

/** Puts saved files back at each `path`, one checkout after the other. */
export const restoreCheckpoints = (
  hosts: Hosts,
  saved: ReadonlyArray<{ readonly checkout: Checkout; readonly commit: string }>,
): Effect.Effect<void, GitError> =>
  Effect.forEach(
    saved,
    ({ checkout, commit }) =>
      Effect.gen(function* () {
        const checkpoints = yield* checkpointsOf(hosts, hostOf(checkout));
        if (checkpoints === undefined)
          return yield* new GitError({
            message: "That machine's Gram is too old to restore files.",
          });
        yield* checkpoints.restore(checkout.path, commit);
      }).pipe(Effect.mapError((error) => new GitError({ message: error.message }))),
    { discard: true },
  );
