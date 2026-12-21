import type { HostId, ThreadId, WorkspaceId } from "@gram/contracts";
import { SHARED_ABSENT, type SharedEntry } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { lstat } from "node:fs/promises";
import { stagedAt } from "./store-bodies.ts";
import type { SetAside, SharedDisplaced, SharedTree, SharedWrite } from "./tree.ts";

export type ThreadOf = Effect.Effect<ThreadId | undefined>;

/** One entry a job logs for its path. */
export interface StoreRow {
  readonly sha256: string | undefined;
  readonly size: number;
  readonly hostId?: HostId;
  readonly thread: ThreadOf;
  readonly conflict?: boolean;
  readonly refused?: boolean;
  readonly unlessLatest?: boolean;
  readonly loser?: boolean;
  readonly stagingFailure?: string;
  readonly winnerAgain?: boolean;
}

/** One body a job keeps: a file it takes, or a path it copies. */
export interface StoreBody {
  readonly sha256: string;
  readonly from: { readonly take: SetAside } | { readonly copy: string };
}

/** What the store's worker does for one change: keep its bodies, then log its rows, in order. */
export interface StoreJob {
  readonly machine?: HostId;
  readonly task?: (tree: SharedTree) => Effect.Effect<void>;
  readonly path: string;
  readonly rows: ReadonlyArray<StoreRow>;
  readonly bodies: ReadonlyArray<StoreBody>;
  readonly onlyIfCopied?: boolean;
  readonly logged?: () => void;
  readonly finish?: () => void;
}

/**
 * What a round's write or delete in the control plane's folder hands the store, once the tree has
 * done it: the version it replaced or deleted, which the tree checked by hash as it took it, and
 * the new one. A file the tree took out and couldn't put back, because another writer took the
 * name meanwhile, is kept and logged under the hash its bytes had in the trash, as a version of
 * its own: neither lost nor passed off as the version the round expected.
 */
export const handedToStore = (deps: {
  readonly hostId: HostId;
  readonly tree: SharedTree;
  /** Marks `path` as being placed, so a listing leaves it; answers what unmarks it. */
  readonly mark: (path: string) => () => void;
  readonly submitted: (job: StoreJob) => Effect.Effect<void>;
  readonly local: ThreadOf;
  readonly remote: ThreadOf;
  readonly conflicts: ReadonlySet<string>;
  readonly refusedBack: ReadonlySet<string>;
  readonly onServer: ReadonlyMap<string, SharedEntry>;
}) => {
  const { hostId, tree, submitted, local, remote, conflicts, refusedBack, onServer } = deps;

  const replacedSize = (path: string, aside: string | undefined) =>
    aside === undefined
      ? Effect.succeed(onServer.get(path)?.size ?? 0)
      : Effect.promise(() =>
          lstat(aside).then(
            (info) => info.size,
            () => 0,
          ),
        );

  const leftInTrash = (path: string, left: SharedDisplaced, unmark: () => void) =>
    left.sha256 === undefined
      ? Effect.sync(unmark)
      : submitted({
          path,
          finish: unmark,
          bodies: [{ sha256: left.sha256, from: { copy: left.at } }],
          rows: [
            {
              sha256: left.sha256,
              size: left.size,
              thread: local,
              unlessLatest: true,
              conflict: true,
            },
          ],
        });

  const placedAndHanded = (write: SharedWrite) =>
    Effect.gen(function* () {
      const unmark = deps.mark(write.path);
      const done = yield* tree.write(write).pipe(Effect.onError(() => Effect.sync(unmark)));
      if (!done.placed) {
        if (done.displaced === undefined) unmark();
        else yield* leftInTrash(write.path, done.displaced, unmark);
        return { placed: false };
      }
      const conflict = conflicts.has(write.path);
      const aside = done.setAside;
      const inTrash = done.displaced;
      const replaced: StoreRow[] =
        write.ifMatch === SHARED_ABSENT
          ? []
          : [
              {
                sha256: write.ifMatch,
                size: inTrash?.size ?? (yield* replacedSize(write.path, aside)),
                thread: local,
                unlessLatest: !conflict,
                conflict,
              },
            ];
      yield* submitted({
        path: write.path,
        finish: unmark,
        bodies: [
          ...(aside === undefined
            ? []
            : [{ sha256: write.ifMatch, from: { take: stagedAt(aside) } }]),
          ...(inTrash === undefined ? [] : [{ sha256: write.ifMatch, from: { copy: inTrash.at } }]),
          { sha256: write.sha256, from: { copy: write.path } },
        ],
        rows: [
          ...replaced,
          {
            sha256: write.sha256,
            size: write.size,
            hostId,
            thread: remote,
            conflict,
            refused: refusedBack.has(write.path),
          },
        ],
      });
      return { placed: true };
    });

  const removedAndHanded = (path: string, ifMatch: string) =>
    Effect.gen(function* () {
      const unmark = deps.mark(path);
      const done = yield* tree
        .remove(path, ifMatch)
        .pipe(Effect.onError(() => Effect.sync(unmark)));
      if (!done.removed) {
        if (done.displaced === undefined) unmark();
        else yield* leftInTrash(path, done.displaced, unmark);
        return { removed: false };
      }
      const trashedAt = done.trash;
      yield* submitted({
        path,
        finish: unmark,
        bodies: trashedAt === undefined ? [] : [{ sha256: ifMatch, from: { copy: trashedAt } }],
        rows: [
          ...(trashedAt === undefined
            ? []
            : [
                {
                  sha256: ifMatch,
                  size: onServer.get(path)?.size ?? 0,
                  thread: local,
                  unlessLatest: true,
                },
              ]),
          { sha256: undefined, size: 0, hostId, thread: remote, unlessLatest: true },
        ],
      });
      return { removed: true };
    });

  return { placedAndHanded, removedAndHanded };
};

const placingKey = (workspaceId: WorkspaceId, path: string) => `${workspaceId}\u0000${path}`;

export const discard = (job: StoreJob) =>
  Effect.gen(function* () {
    for (const body of job.bodies)
      if ("take" in body.from) {
        const { take } = body.from;
        yield* Effect.promise(() => take.drop());
      }
    job.finish?.();
  });

export const pendingChanges = () => {
  const placing = new Map<string, number>();
  const pending = new Map<string, Set<StoreJob>>();
  const mark = (workspaceId: WorkspaceId, path: string) => {
    const key = placingKey(workspaceId, path);
    placing.set(key, (placing.get(key) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (placing.get(key) ?? 1) - 1;
      if (left > 0) placing.set(key, left);
      else placing.delete(key);
    };
  };

  const marked = (workspaceId: WorkspaceId, path: string) =>
    placing.has(placingKey(workspaceId, path));

  const track = (workspaceId: WorkspaceId, job: StoreJob): StoreJob => {
    const key = placingKey(workspaceId, job.path);
    const jobs = pending.get(key) ?? new Set<StoreJob>();
    pending.set(key, jobs);
    const tracked: StoreJob = {
      ...job,
      finish: () => {
        if (!jobs.delete(tracked)) return;
        if (jobs.size === 0) pending.delete(key);
        job.finish?.();
      },
    };
    jobs.add(tracked);
    return tracked;
  };
  const busy = (workspaceId: WorkspaceId, path: string) =>
    marked(workspaceId, path) || pending.has(placingKey(workspaceId, path));
  const stagedLater = (workspaceId: WorkspaceId, job: StoreJob, hash: string) => {
    const jobs = pending.get(placingKey(workspaceId, job.path));
    if (jobs === undefined) return false;
    for (const other of jobs) {
      if (
        other !== job &&
        other.bodies.some(
          (b) => b.sha256 === hash && ("take" in b.from || b.from.copy !== job.path),
        )
      )
        return true;
    }
    return false;
  };
  return { mark, busy, track, stagedLater };
};

export const stopQueue = (
  workspaceId: WorkspaceId,
  queue: Queue.Queue<StoreJob>,
  running: StoreJob | undefined,
  stopped:
    | ((workspaceId: WorkspaceId, paths: readonly string[]) => Effect.Effect<void>)
    | undefined,
) =>
  Effect.gen(function* () {
    const left = yield* Queue.clear(queue).pipe(Effect.catchCause(() => Effect.succeed([])));
    Queue.shutdownUnsafe(queue);
    const jobs = running === undefined ? left : [running, ...left];
    const changes = jobs.filter(
      (job) =>
        job.rows.some((row) => row.loser === true) ||
        job.bodies.some((body) => "take" in body.from || body.from.copy !== job.path),
    );
    if (changes.length > 0) {
      yield* Effect.logWarning("shared folder: stopped while saving replaced versions").pipe(
        Effect.annotateLogs({
          workspaceId,
          changes: changes.map((job) => ({
            path: job.path,
            hostId: job.machine ?? "server",
          })),
        }),
      );
      if (stopped !== undefined)
        yield* stopped(
          workspaceId,
          changes.map((job) => job.path),
        );
    }
    for (const job of left) yield* discard(job);
  });
