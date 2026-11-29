import { existsSync } from "node:fs";
import { homedir } from "node:os";
import {
  type Checkout,
  type HostId,
  HostUnavailable,
  isLocalHost,
  LOCAL_HOST_ID,
  type Project,
  type Thread,
} from "@gram/contracts";
import type { HostHello } from "@gram/contracts/host";
import { type ProcShape, WorktreeError, type Worktrees } from "@gram/git";
import * as Effect from "effect/Effect";
import { makeAdmission } from "./admission.ts";
import { HOST_FEATURES, HOST_SERVES, type HostConnection, type HostWorktrees } from "./protocol.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { cloneIdentityOf } from "./repos.ts";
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
}

const notCloned = () =>
  new WorktreeError({
    reason: "failed",
    message:
      "This computer has no project that is a clone of that repository. Add the repository as a project here first.",
    dirty: false,
  });

/**
 * This computer as a move's end, run in the server: the same keep, restore and conversation
 * calls a machine's host serves, over this computer's own folders, git and CLI homes. A folder is
 * made again in the clone a project here already is (the project's root, by its origin), never in
 * a clone made for the move; a repository with no project here is refused.
 */
export const localMoveEnd = (deps: LocalMoveEndDeps): MoveEnd => {
  const ensure = (url: string) =>
    Effect.gen(function* () {
      const identity = cloneIdentityOf(url);
      const project = (yield* deps.projects).find(
        (each) =>
          identity !== undefined && each.originIdentity === identity && existsSync(each.root),
      );
      if (project === undefined) return yield* notCloned();
      return { path: project.root };
    });
  const stop = stopOn({
    proc: deps.proc,
    busy: Effect.succeed({ turns: 0, terminals: 0, clones: 0, checks: 0 }),
    admission: makeAdmission(),
    ...(deps.protocols === undefined ? {} : { protocols: deps.protocols }),
    ensure: (url) => ensure(url),
  });
  return {
    hello: { hostId: LOCAL_HOST_ID, capabilities: HOST_SERVES, features: HOST_FEATURES },
    repos: { ensure },
    worktrees: { remove: deps.worktrees.remove },
    stop: { keep: stop.keep, ...(stop.restore === undefined ? {} : { restore: stop.restore }) },
    sessionCarry: sessionCarryOn(
      deps.roots ?? sessionCarryRootsFrom(process.env, homedir(), deps.dataDir),
    ),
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
