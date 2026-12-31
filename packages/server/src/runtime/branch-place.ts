import {
  type Checkout,
  type CheckoutInUse,
  type GitError,
  hostOf,
  type HostUnavailable,
  InvalidState,
  isLocalHost,
  type NotFound,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { WorkerHostsShape } from "../host/worker-host.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { CheckoutsWithOthers, ThreadCreator } from "./create-in-checkout.ts";
import type { ThreadPoint } from "./thread-runtimes-shape.ts";
import { findCheckpoints, restoreCheckpoints, saveCheckpoints } from "./turn-files.ts";
import { projectAt } from "../git/recorded-clone.ts";

const FILES_AS_BRANCHED = "branch";

/** The files of a point in every one of the thread's repositories, or undefined where any has none. */
export const filesOfPoint = (
  hosts: Pick<WorkerHostsShape, "get">,
  point: Pick<ThreadPoint, "thread" | "files" | "now">,
) =>
  Effect.gen(function* () {
    const { thread } = point;
    const checkouts = [thread.checkout, ...(thread.extraCheckouts ?? [])];
    const saved =
      point.now && (yield* saveCheckpoints(hosts, thread.id, FILES_AS_BRANCHED, checkouts));
    for (const id of saved ? [FILES_AS_BRANCHED, ...point.files] : point.files) {
      const found = yield* findCheckpoints(hosts, thread.id, id, checkouts);
      if (found !== undefined) return found;
    }
    return undefined;
  });

const placesOf = (thread: Pick<Thread, "checkout" | "extraCheckouts">) =>
  [thread.checkout, ...(thread.extraCheckouts ?? [])].map(({ path }) => path);

/**
 * What a branch's agent is told of its folders. The conversation it goes on with names its source's,
 * where the source may still be at work: without this the agent reads and writes there.
 */
export const branchFoldersNote = (
  thread: Pick<Thread, "checkout" | "extraCheckouts" | "branchedAt">,
  source: Pick<Thread, "checkout" | "extraCheckouts"> | undefined,
): string | undefined => {
  if (thread.branchedAt === undefined) return undefined;
  const own = placesOf(thread);
  const others = (source === undefined ? [] : placesOf(source)).filter(
    (path) => !own.includes(path),
  );
  if (source !== undefined && others.length === 0) return undefined;
  return [
    "This conversation was branched from another thread",
    `Your files are in ${own.join(", ")}: your own copy, on a branch of its own. The conversation so far may name the other thread's folder${others.length === 0 ? "" : ` (${others.join(", ")})`}. That thread goes on without you, so don't read, change or run anything there, and take no notice of its files changing. A file named there is at the same place under your own folder.`,
  ].join("\n");
};

/** `branchFoldersNote` for a thread as its session opens, with its source as it now stands. */
export const branchFoldersFor =
  (store: Pick<ThreadStoreShape, "getThread">) =>
  (thread: Thread): Effect.Effect<string | undefined> => {
    const from = thread.branchedAt === undefined ? undefined : thread.forkedFrom?.threadId;
    return from === undefined
      ? Effect.succeed(branchFoldersNote(thread, undefined))
      : store.getThread(from).pipe(
          Effect.orElseSucceed(() => undefined),
          Effect.map((source) => branchFoldersNote(thread, source)),
        );
  };

export interface BranchPlace extends CheckoutsWithOthers {
  readonly projectRoot: string;
  readonly files: "point" | "latest";
  /** Takes the new worktrees away again, for a branch that couldn't be made. */
  readonly remove: Effect.Effect<void>;
}

/**
 * A worktree for a branch in each of its source's repositories, on the source's machine and all on
 * `branch`. With the point's files saved, each starts from the commit the source was at then and is
 * given those files; else, and where a repository inside one had files of its own, from the
 * source's branch as it is now.
 */
export const prepareBranchPlace = (
  {
    hosts,
    store,
    prepare,
  }: {
    readonly hosts: Pick<WorkerHostsShape, "get" | "awaited">;
    readonly store: Pick<ThreadStoreShape, "listProjects">;
    readonly prepare: ThreadCreator["prepare"];
  },
  point: Pick<ThreadPoint, "thread" | "files" | "now">,
  branch: string,
): Effect.Effect<
  BranchPlace,
  InvalidState | NotFound | GitError | CheckoutInUse | HostUnavailable
> =>
  Effect.gen(function* () {
    const { thread } = point;
    yield* hosts.awaited(hostOf(thread.checkout), thread.id);
    const found = yield* filesOfPoint(hosts, point);
    const saved = found?.some(({ incomplete }) => incomplete) === true ? undefined : found;
    const projects = yield* store.listProjects;
    const rootOf = (checkout: Checkout, index: number) => {
      const project =
        index === 0
          ? projects.find((each) => each.id === thread.projectId)
          : (projects.find(
              (each) =>
                checkout.cloneIdentity !== undefined &&
                each.originIdentity === checkout.cloneIdentity,
            ) ??
            (isLocalHost(checkout) && checkout.repoRoot !== undefined
              ? projectAt(projects, checkout.repoRoot)
              : undefined));
      return project?.root ?? (isLocalHost(checkout) ? checkout.repoRoot : undefined);
    };
    const headNow = (checkout: Checkout) =>
      hosts.get(hostOf(checkout)).pipe(
        Effect.flatMap((host) => host.git.local(checkout.path)),
        Effect.map((state) => (state.head === "" ? checkout.branch : state.head)),
        Effect.orElseSucceed(() => checkout.branch),
      );
    const made: Array<Checkout> = [];
    const remove = Effect.suspend(() =>
      Effect.forEach(
        made.filter((checkout) => checkout.worktreeSetup !== undefined),
        (checkout) =>
          hosts.get(hostOf(checkout)).pipe(
            Effect.flatMap((host) =>
              host.worktrees.remove({
                repoPath: checkout.repoRoot ?? checkout.path,
                worktreeDir: checkout.path,
                force: true,
                openCheckouts: [],
              }),
            ),
            Effect.catch((error) =>
              Effect.logWarning("couldn't take back a branch's worktree").pipe(
                Effect.annotateLogs({ path: checkout.path, reason: error.message }),
              ),
            ),
          ),
        { discard: true },
      ),
    );
    return yield* Effect.gen(function* () {
      const sources = [thread.checkout, ...(thread.extraCheckouts ?? [])];
      const roots: Array<string> = [];
      for (const [index, source] of sources.entries()) {
        const root = rootOf(source, index);
        if (root === undefined)
          return yield* new InvalidState({
            message:
              "One of the thread's repositories isn't in this workspace any more, so it can't be branched.",
          });
        roots.push(root);
      }
      for (const [index, source] of sources.entries()) {
        const base = saved?.[index]?.head ?? (yield* headNow(source));
        const { base: _start, ...checkout } = yield* prepare(
          {
            kind: "newWorktree",
            branch,
            ...(base === undefined ? {} : { base }),
            ...(isLocalHost(source) ? {} : { hostId: hostOf(source) }),
            ...(source.untrusted === true ? { untrusted: true } : {}),
          },
          roots[index]!,
        );
        made.push({ ...checkout, ...(source.base === undefined ? {} : { base: source.base }) });
        if (checkout.kind !== "worktree")
          return yield* new InvalidState({
            message: `A branch needs a worktree of its own, and ${branch} is checked out already.`,
          });
      }
      if (saved !== undefined)
        yield* restoreCheckpoints(
          hosts,
          saved.map(({ commit }, index) => ({ checkout: made[index]!, commit })),
        );
      const [checkout, ...extraCheckouts] = made;
      const moved = new Map(
        (thread.extraCheckouts ?? []).map(({ path }, index) => [path, extraCheckouts[index]!.path]),
      );
      return {
        projectRoot: roots[0]!,
        checkout: checkout!,
        extraCheckouts,
        additionalDirectories: (thread.additionalDirectories ?? []).map(
          (path) => moved.get(path) ?? path,
        ),
        files: saved === undefined ? ("latest" as const) : ("point" as const),
        remove,
      };
    }).pipe(Effect.onError(() => remove));
  });
