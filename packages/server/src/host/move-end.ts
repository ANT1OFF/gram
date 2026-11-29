import { existsSync } from "node:fs";
import { homedir } from "node:os";
import * as nodePath from "node:path";
import {
  type Checkout,
  type HostId,
  HostUnavailable,
  isLocalHost,
  LOCAL_HOST_ID,
  type Project,
  type Thread,
  type ThreadRelocated,
} from "@gram/contracts";
import { HostFailed, type HostHello } from "@gram/contracts/host";
import {
  excludeWorktreesFolder,
  git,
  Proc,
  type ProcShape,
  WorktreeError,
  type Worktrees,
  writeWorktreeTree,
} from "@gram/git";
import * as Effect from "effect/Effect";
import { makeAdmission } from "./admission.ts";
import { HOST_FEATURES, HOST_SERVES, type HostConnection, type HostWorktrees } from "./protocol.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { cloneIdentityOf, repositoryOfIdentity } from "./repos.ts";
import { sessionCarryOn, sessionCarryRootsFrom, type SessionCarryRoots } from "./session-carry.ts";
import { stopOn } from "./stop.ts";

/**
 * What a move asks of a machine it leaves or goes to (`host/worker-move.ts`): to keep a folder's
 * work at the remote and make it again from there, to remove a folder, and to read and place the
 * agent's conversation. Another machine's host connection is one; this computer's is
 * `localMoveEnd`.
 */
export interface MoveEnd {
  readonly hello: Pick<HostHello, "hostId" | "capabilities" | "features">;
  readonly repos: Pick<HostConnection["repos"], "ensure">;
  readonly worktrees: Pick<HostWorktrees, "remove">;
  readonly stop: Pick<HostConnection["stop"], "keep" | "restore">;
  readonly sessionCarry?: HostConnection["sessionCarry"];
  /**
   * Why the folder `cwd` is no longer as its work was kept at `commit`, or undefined when it is:
   * its files are that commit's tree, its HEAD at or below it, and it holds no other repository
   * (a submodule, or a clone made in it), whose own work a keep doesn't carry. This computer's
   * alone: a folder here is removed only when this says nothing.
   */
  readonly keptAsIs?: (cwd: string, commit: string) => Effect.Effect<string | undefined>;
  /** This end for a move of `thread`: this computer's makes its folder in the thread's own project. */
  readonly forThread?: (thread: Thread) => MoveEnd;
  /**
   * The commit `branch` was at the remote as the folder `cwd` last knew it (its remote-tracking
   * branch), or undefined when it never was there. This computer's alone.
   */
  readonly remoteTip?: (cwd: string, branch: string) => Effect.Effect<string | undefined>;
}

/** Why a move can't use this computer: a server that runs no work here (headless). */
export const NO_LOCAL_END =
  "This Gram runs no work on its own computer, so a worker can't move to or from it.";

/** What `localMoveEnd` works with: this computer's git, its projects and its data folder. */
export interface LocalMoveEndDeps {
  readonly proc: ProcShape;
  readonly worktrees: Pick<Worktrees["Service"], "remove">;
  readonly projects: Effect.Effect<ReadonlyArray<Project>>;
  /** Gram's data folder: its own Codex home and where carried files are staged. */
  readonly dataDir: string;
  /** Where its agents keep their conversations; this computer's own CLI homes unless given. */
  readonly roots?: SessionCarryRoots;
  /** The transports a push or fetch may use (`StopDeps.protocols`); tests allow `file`. */
  readonly protocols?: string;
  /** The project a folder is made in first, when it is a clone of the repository: the thread's. */
  readonly prefer?: string;
}

const notCloned = () =>
  new WorktreeError({
    reason: "failed",
    message:
      "This computer has no project that is a clone of that repository. Add the repository as a project here first.",
    dirty: false,
  });

/** A folder name a move makes: plain, never one that a path could read as a way out. */
export const PLAIN_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Where a thread's folder on this computer may be made or removed by a move. */
export const inWorktreesOf = (repoRoot: string, cwd: string): boolean =>
  nodePath.resolve(nodePath.dirname(cwd)) === nodePath.resolve(repoRoot, ".worktrees") &&
  PLAIN_FOLDER.test(nodePath.basename(cwd));

const refused = (message: string) => new HostFailed({ message });
const rootOf = (project: Project) => project.repoRoot ?? project.root;

const branchHolder = (clone: string, branch: string) =>
  git(clone, ["worktree", "list", "--porcelain"], { timeoutMs: 10_000 }).pipe(
    Effect.map((out) => {
      let at: string | undefined;
      for (const line of out.stdout.split("\n")) {
        if (line.startsWith("worktree ")) at = line.slice("worktree ".length);
        else if (line === `branch refs/heads/${branch}`) return at;
      }
      return undefined;
    }),
  );

/**
 * This computer as a move's end, run in the server: the same keep, restore and conversation
 * calls a machine's host serves, over this computer's own folders, git and CLI homes. A folder is
 * made again in the clone a project here already is (the thread's own project first, at its
 * repository's top), never in a clone made for the move, and only as a plain folder directly
 * under that clone's `.worktrees`; a repository with no project here is refused. It never takes
 * a branch from the project's own checkout or another worktree: a branch checked out anywhere in
 * that clone refuses the move, naming the folder.
 */
export const localMoveEnd = (deps: LocalMoveEndDeps): MoveEnd => {
  const ensure = (url: string) =>
    Effect.gen(function* () {
      const identity = cloneIdentityOf(url);
      const clones = (yield* deps.projects).filter(
        (each) =>
          identity !== undefined && each.originIdentity === identity && existsSync(rootOf(each)),
      );
      const project = clones.find((each) => each.id === deps.prefer) ?? clones[0];
      if (project === undefined) return yield* notCloned();
      return { path: rootOf(project) };
    });
  const stop = stopOn({
    proc: deps.proc,
    busy: Effect.succeed({ turns: 0, terminals: 0, clones: 0, checks: 0 }),
    admission: makeAdmission(),
    ...(deps.protocols === undefined ? {} : { protocols: deps.protocols }),
    ensure: (url) => ensure(url),
  });
  const restore = stop.restore;
  const guarded: HostConnection["stop"]["restore"] =
    restore === undefined
      ? undefined
      : (request) =>
          Effect.gen(function* () {
            const { path: clone } = yield* ensure(request.url).pipe(
              Effect.mapError((error) => refused(error.message)),
            );
            if (!inWorktreesOf(clone, request.cwd))
              return yield* refused(
                "A folder moved to this computer is made only as a plain folder directly under its project's .worktrees.",
              );
            if (request.branch !== undefined) {
              const holder = yield* branchHolder(clone, request.branch).pipe(
                Effect.provideService(Proc, deps.proc),
                Effect.orElseSucceed(() => clone),
              );
              if (holder !== undefined)
                return yield* refused(
                  `${request.branch} is checked out in ${holder} on this computer. Switch that folder to another branch, then move it again.`,
                );
            }
            const common = yield* git(clone, [
              "rev-parse",
              "--path-format=absolute",
              "--git-common-dir",
            ]).pipe(
              Effect.map((out) => out.stdout.trim()),
              Effect.provideService(Proc, deps.proc),
              Effect.orElseSucceed(() => ""),
            );
            if (common !== "") excludeWorktreesFolder(common);
            return yield* restore(request);
          });
  const keptAsIs = (cwd: string, commit: string) =>
    Effect.gen(function* () {
      const tree = yield* writeWorktreeTree(cwd);
      const kept = yield* git(cwd, ["rev-parse", "--verify", `${commit}^{tree}`]);
      if (kept.status !== 0 || kept.stdout.trim() !== tree)
        return "it has changed since its work was kept";
      const below = yield* git(cwd, ["merge-base", "--is-ancestor", "HEAD", commit]);
      if (below.status !== 0) return "it has commits made after its work was kept";
      const entries = yield* git(cwd, ["ls-tree", "-r", tree]);
      if (entries.stdout.split("\n").some((line) => line.startsWith("160000 ")))
        return "it holds another repository (a submodule, or a clone made in it), whose own work doesn't move with it";
      return undefined;
    }).pipe(
      Effect.provideService(Proc, deps.proc),
      Effect.catchCause(() => Effect.succeed<string | undefined>("it couldn't be checked")),
    );
  return {
    hello: { hostId: LOCAL_HOST_ID, capabilities: HOST_SERVES, features: HOST_FEATURES },
    repos: { ensure },
    worktrees: { remove: deps.worktrees.remove },
    stop: { keep: stop.keep, ...(guarded === undefined ? {} : { restore: guarded }) },
    remoteTip: (cwd, branch) =>
      git(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}^{commit}`], {
        timeoutMs: 10_000,
      }).pipe(
        Effect.map((out) => out.stdout.trim()),
        Effect.map((head) => (/^[0-9a-f]{40}$/.test(head) ? head : undefined)),
        Effect.provideService(Proc, deps.proc),
        Effect.orElseSucceed(() => undefined),
      ),
    sessionCarry: sessionCarryOn(
      deps.roots ?? sessionCarryRootsFrom(process.env, homedir(), deps.dataDir),
    ),
    keptAsIs,
    forThread: (thread) => localMoveEnd({ ...deps, prefer: thread.projectId }),
  };
};

/** The end of a move on `id`: this computer's (`local`), or the machine's host connection. */
export const moveEndsOf =
  (hosts: Pick<RemoteHostsShape, "connection">, local: MoveEnd | undefined) =>
  (id: HostId): Effect.Effect<MoveEnd, HostUnavailable> =>
    isLocalHost({ hostId: id })
      ? local === undefined
        ? Effect.fail(new HostUnavailable({ hostId: id, message: NO_LOCAL_END }))
        : Effect.succeed(local)
      : hosts.connection(id);

/**
 * `thread` with each of its folders on this computer given the repository it is a clone of,
 * which a folder here doesn't record: its project's (`Project.originIdentity`), the project
 * whose root it was made in, or for the main folder the thread's own project.
 */
export const withOrigins = (thread: Thread, projects: ReadonlyArray<Project>): Thread => {
  const originOf = (folder: Checkout, main: boolean) =>
    projects.find(
      (each) =>
        (folder.repoRoot !== undefined && each.root === folder.repoRoot) ||
        (main && each.id === thread.projectId),
    )?.originIdentity;
  const filled = (folder: Checkout, main: boolean): Checkout => {
    if (!isLocalHost(folder) || folder.cloneIdentity !== undefined) return folder;
    const origin = originOf(folder, main);
    return origin === undefined || origin === "" ? folder : { ...folder, cloneIdentity: origin };
  };
  return {
    ...thread,
    checkout: filled(thread.checkout, true),
    ...(thread.extraCheckouts === undefined
      ? {}
      : { extraCheckouts: thread.extraCheckouts.map((each) => filled(each, false)) }),
  };
};

/**
 * What a provider that takes a worker's move up from this computer is owed
 * (`ThreadRelocated.handOver` with `up`): the one branch Gram gave its main folder, by repository,
 * at the commit this computer last knew it at the remote. None for a branch never pushed: no
 * machine owns it, so the new machine makes it as its own.
 */
export const upHandOverOf = (
  source: MoveEnd,
  folder: Checkout,
  from: string,
): Effect.Effect<NonNullable<ThreadRelocated["handOver"]> | undefined> =>
  Effect.gen(function* () {
    const repository =
      folder.cloneIdentity === undefined ? undefined : repositoryOfIdentity(folder.cloneIdentity);
    if (repository === undefined || folder.branch === undefined || source.remoteTip === undefined)
      return undefined;
    const head = yield* source.remoteTip(folder.path, folder.branch);
    if (head === undefined) return undefined;
    return { machine: from, up: true, branches: [{ repository, branch: folder.branch, head }] };
  });
