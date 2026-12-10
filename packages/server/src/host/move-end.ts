import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import * as nodePath from "node:path";
import {
  arrivedUntrusted,
  type CarriedSessionRef,
  type Checkout,
  InvalidState,
  isCarriedFileOf,
  type HostId,
  HostUnavailable,
  isLocalHost,
  LOCAL_HOST_ID,
  type Project,
  type Thread,
  type ThreadNotFound,
  withArrivedTrusted,
  type ThreadRelocated,
} from "@gram/contracts";
import { HostFailed, type HostHello } from "@gram/contracts/host";
import {
  canonicalizeOrOwned,
  excludeWorktreesFolder,
  git,
  isStrictlyInside,
  markUntrustedWorktree,
  prHead,
  Proc,
  type ProcShape,
  WorktreeError,
  type Worktrees,
  trustWorktree,
  tryRealPathSync,
  writeWorktreeTree,
} from "@gram/git";
import { encodeCwdExact } from "../orchestration/claude-project-path.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import * as Effect from "effect/Effect";
import { makeAdmission } from "./admission.ts";
import { HOST_FEATURES, HOST_SERVES, type HostConnection, type HostWorktrees } from "./protocol.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { originOnlyIs } from "./origin-reach.ts";
import { cloneIdentityOf, repositoryOfIdentity } from "./repos.ts";
import { sessionCarryOn, sessionCarryRootsFrom, type SessionCarryRoots } from "./session-carry.ts";
import { stopOn } from "./stop.ts";
import { carriedRefOf, heldOf, inWorktreesOf } from "./moved-folders.ts";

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
   * Marks a folder a move made here untrusted in the folder itself (`markUntrustedWorktree`), so
   * a thread opened in it later is too. This computer's alone; fails when it can't be written.
   */
  readonly markUntrusted?: (cwd: string) => Effect.Effect<void, InvalidState>;
  /**
   * The commit `branch` was at the remote as the folder `cwd` last knew it (its remote-tracking
   * branch), or undefined when `origin` is no longer `identity` (the repository named), when that
   * ref was ever moved by anything but this computer's own pushes there (a fetch brings someone
   * else's commits) or its reflog doesn't reach back to its creation, or when that commit isn't
   * in this computer's own branch of that name. This computer's alone.
   */
  readonly remoteTip?: (
    cwd: string,
    branch: string,
    identity: string,
  ) => Effect.Effect<string | undefined>;
  /**
   * Pull request `number` of `repository` (`owner/name` on github.com) as GitHub has it, read
   * with this computer's own `gh` sign-in: whether it is open, whether its head branch is in that
   * same repository, and that branch and its commit. Undefined when it couldn't be read. This
   * computer's alone.
   */
  readonly pullRequestHead?: (
    cwd: string,
    repository: string,
    number: number,
  ) => Effect.Effect<PullRequestHead | undefined>;
  /**
   * How the folder `cwd`'s own branch `branch` stands against `commit` (`BranchAgainst`). This
   * computer's alone.
   */
  readonly branchAgainst?: (
    cwd: string,
    branch: string,
    commit: string,
  ) => Effect.Effect<BranchAgainst>;
  /**
   * The commit `branch` is at in the clone `cwd`, whichever branch it has checked out; undefined
   * when it can't be read. This computer's alone.
   */
  readonly branchHead?: (cwd: string, branch: string) => Effect.Effect<string | undefined>;
}

/**
 * A pull request as github.com has it (`MoveEnd.pullRequestHead`). A draft is open: it is the
 * person's own pull request, pushed to as any other.
 */
export interface PullRequestHead {
  readonly open: boolean;
  /** Its title as GitHub gives it, for the person's card. */
  readonly title: string;
  /** Its head branch is in the repository it was asked in: not a fork's. */
  readonly sameRepository: boolean;
  readonly branch: string;
  /** The commit its head branch is at; undefined when GitHub didn't say. */
  readonly head: string | undefined;
}

/**
 * A folder's branch against a commit: at it; ahead of it (commits not pushed there yet); behind
 * it or apart from it (the commit has what this branch doesn't, or this computer doesn't have
 * the commit at all); the folder isn't on that branch; or it couldn't be read.
 */
export type BranchAgainst = "same" | "ahead" | "behind" | "apart" | "elsewhere" | "unread";

const onGithubCom = (url: string): boolean => {
  try {
    return new URL(url).hostname === "github.com";
  } catch {
    return false;
  }
};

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
  /**
   * The conversation a move up left here (`ThreadRelocated.leftHere`), with where it was: set
   * aside, renamed, when a move brings the thread back and finds exactly that file.
   */
  readonly leftHere?: {
    readonly ref: CarriedSessionRef;
    readonly name: string;
    readonly sha256: string;
  };
  /**
   * The thread's folders here an earlier move still owes, each with the commit kept: one that
   * holds the branch a move brings back, still exactly as kept, lets go of it (its HEAD is
   * detached, its files untouched) and stays until the debt is paid.
   */
  readonly heldHere?: ReadonlyArray<{ readonly cwd: string; readonly commit?: string | undefined }>;
}

const notCloned = () =>
  new WorktreeError({
    reason: "failed",
    message:
      "This computer has no project that is a clone of that repository. Add the repository as a project here first.",
    dirty: false,
  });

const readFirstLine = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, "utf8").split("\n")[0];
  } catch {
    return undefined;
  }
};

const refused = (message: string) => new HostFailed({ message });
const rootOf = (project: Project) => project.repoRoot ?? project.root;

/** How many entries a folder here is searched for another repository before it is left as is. */
export const WALK_MOST = 50_000;

const repositoryIn = (dirs: ReadonlyArray<string>): boolean | "unread" => {
  const queue = [...dirs];
  let seen = 0;
  while (queue.length > 0) {
    const dir = queue.pop()!;
    let entries: Array<fs.Dirent>;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++seen > WALK_MOST) return "unread";
      if (entry.name === ".git") return true;
      if (entry.isDirectory() && entry.name !== "node_modules")
        queue.push(nodePath.join(dir, entry.name));
    }
  }
  return false;
};

const digestOf = (path: string): string | undefined => {
  try {
    return createHash("sha256").update(fs.readFileSync(path)).digest("hex");
  } catch {
    return undefined;
  }
};

const setAside = (roots: SessionCarryRoots, left: LocalMoveEndDeps["leftHere"]): void => {
  if (left === undefined || !isCarriedFileOf(left.ref.agent, left.ref.sessionId, left.name)) return;
  const root =
    left.ref.agent === "claude"
      ? roots.claudeProjects === undefined
        ? undefined
        : nodePath.join(roots.claudeProjects, encodeCwdExact(canonicalizeOrOwned(left.ref.cwd)))
      : roots.codexSessions(left.ref.home);
  if (root === undefined) return;
  const file = nodePath.join(root, left.name);
  if (!isStrictlyInside(root, file) || digestOf(file) !== left.sha256) return;
  const aside = `.before-move-${Date.now()}`;
  fs.renameSync(file, `${file}${aside}`);
  const folder = nodePath.join(root, left.ref.sessionId);
  if (left.ref.agent === "claude" && fs.existsSync(folder))
    fs.renameSync(folder, `${folder}${aside}`);
};

const leftHereOf = (thread: Thread): LocalMoveEndDeps["leftHere"] => {
  const moved = thread.relocated;
  const left = moved?.leftHere;
  if (moved === undefined || left === undefined || !isLocalHost({ hostId: moved.fromHost }))
    return undefined;
  const ref = carriedRefOf(thread, moved.fromPath);
  return typeof ref === "string" ? undefined : { ref, name: left.name, sha256: left.sha256 };
};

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
 * that clone refuses the move, naming the folder, unless it is a folder of the thread's an earlier
 * move holds here, still as kept, which lets go of it. A folder is checked as kept before it is
 * removed (`keptAsIs`): its tree and HEAD, no lock and no link at its path, and no repository of
 * its own anywhere in it, what git ignores included but for `node_modules` (past `WALK_MOST`
 * entries it is left unchecked, and so not removed). A conversation a move up left here, still
 * exactly as it was, is renamed aside before the newer one is placed; one the person went on with
 * is never touched.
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
              const held = deps.heldHere?.find((each) => each.cwd === holder);
              const freed =
                held?.commit !== undefined &&
                (yield* keptAsIs(held.cwd, held.commit)) === undefined &&
                (yield* git(held.cwd, ["checkout", "--quiet", "--detach"]).pipe(
                  Effect.map((out) => out.status === 0),
                  Effect.provideService(Proc, deps.proc),
                  Effect.orElseSucceed(() => false),
                ));
              if (holder !== undefined && !freed)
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
  const roots = deps.roots ?? sessionCarryRootsFrom(process.env, homedir(), deps.dataDir);
  const carried = sessionCarryOn(roots);
  const carry: MoveEnd["sessionCarry"] = {
    ...carried,
    place: (request) =>
      Effect.sync(() => setAside(roots, deps.leftHere)).pipe(
        Effect.andThen(carried.place(request)),
      ),
  };
  const keptAsIs = (cwd: string, commit: string) =>
    Effect.gen(function* () {
      if (tryRealPathSync(cwd) !== nodePath.resolve(cwd) || !fs.lstatSync(cwd).isDirectory())
        return "a link stands at its path, so it isn't the folder Gram made";
      const listed = yield* git(cwd, ["worktree", "list", "--porcelain"]);
      const entry = listed.stdout
        .split("\n\n")
        .find((block) => block.startsWith(`worktree ${cwd}\n`));
      if (entry?.split("\n").some((line) => line === "locked" || line.startsWith("locked ")))
        return "it is locked (`git worktree lock`)";
      const tree = yield* writeWorktreeTree(cwd);
      const kept = yield* git(cwd, ["rev-parse", "--verify", `${commit}^{tree}`]);
      if (kept.status !== 0 || kept.stdout.trim() !== tree)
        return "it has changed since its work was kept";
      const below = yield* git(cwd, ["merge-base", "--is-ancestor", "HEAD", commit]);
      if (below.status !== 0) return "it has commits made after its work was kept";
      const entries = yield* git(cwd, ["ls-tree", "-r", tree]);
      const ignored = yield* git(cwd, [
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--directory",
      ]);
      const inIgnored = repositoryIn(
        ignored.stdout
          .split("\n")
          .filter((dir) => dir.endsWith("/") && !/(?:^|\/)node_modules\/$/.test(dir))
          .map((dir) => nodePath.join(cwd, dir)),
      );
      if (inIgnored === "unread") return "what git ignores in it was too much to check";
      if (entries.stdout.split("\n").some((line) => line.startsWith("160000 ")) || inIgnored)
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
    remoteTip: (cwd, branch, identity) =>
      Effect.gen(function* () {
        if (!(yield* originOnlyIs(cwd, identity))) return undefined;
        const tip = yield* git(
          cwd,
          ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}^{commit}`],
          { timeoutMs: 10_000 },
        );
        const head = tip.stdout.trim();
        if (tip.status !== 0 || !/^[0-9a-f]{40}$/.test(head)) return undefined;
        const log = yield* git(
          cwd,
          ["reflog", "--format=%gs%x00%H", `refs/remotes/origin/${branch}`],
          { timeoutMs: 10_000 },
        );
        const entries = log.stdout
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => line.split("\0"));
        const pushedOnly =
          log.status === 0 &&
          entries[0]?.[1] === head &&
          entries.every(([said]) => said?.startsWith("update by push") === true);
        if (!pushedOnly) return undefined;
        const logFile = yield* git(cwd, [
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          `logs/refs/remotes/origin/${branch}`,
        ]);
        const first = readFirstLine(logFile.stdout.trim());
        if (first === undefined || !/^0{40}\s/.test(first)) return undefined;
        const ours = yield* git(
          cwd,
          ["merge-base", "--is-ancestor", head, `refs/heads/${branch}`],
          { timeoutMs: 10_000 },
        );
        return ours.status === 0 ? head : undefined;
      }).pipe(
        Effect.provideService(Proc, deps.proc),
        Effect.orElseSucceed(() => undefined),
      ),
    pullRequestHead: (cwd, repository, number) =>
      prHead(cwd, number, repository).pipe(
        Effect.map((found): PullRequestHead | undefined =>
          !onGithubCom(found.url)
            ? undefined
            : {
                open: found.state === "OPEN",
                title: found.title,
                sameRepository:
                  !found.fork &&
                  found.repo.toLowerCase() === repository.toLowerCase() &&
                  (found.headRepo === undefined ||
                    found.headRepo.toLowerCase() === repository.toLowerCase()),
                branch: found.headRefName,
                head:
                  found.headRefOid !== undefined && /^[0-9a-f]{40}$/.test(found.headRefOid)
                    ? found.headRefOid
                    : undefined,
              },
        ),
        Effect.provideService(Proc, deps.proc),
        Effect.orElseSucceed(() => undefined),
      ),
    branchAgainst: (cwd, branch, commit) =>
      Effect.gen(function* () {
        const on = yield* git(cwd, ["symbolic-ref", "--quiet", "HEAD"], { timeoutMs: 10_000 });
        if (on.status !== 0 || on.stdout.trim() !== `refs/heads/${branch}`)
          return "elsewhere" as const;
        const local = yield* git(
          cwd,
          ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
          { timeoutMs: 10_000 },
        );
        const mine = local.stdout.trim();
        if (local.status !== 0 || !/^[0-9a-f]{40}$/.test(mine)) return "unread" as const;
        if (mine === commit) return "same" as const;
        const known = yield* git(cwd, ["cat-file", "-e", `${commit}^{commit}`], {
          timeoutMs: 10_000,
        });
        if (known.status !== 0) return "apart" as const;
        const holdsIt = yield* git(cwd, ["merge-base", "--is-ancestor", commit, mine], {
          timeoutMs: 10_000,
        });
        if (holdsIt.status === 0) return "ahead" as const;
        const heldByIt = yield* git(cwd, ["merge-base", "--is-ancestor", mine, commit], {
          timeoutMs: 10_000,
        });
        return heldByIt.status === 0 ? ("behind" as const) : ("apart" as const);
      }).pipe(
        Effect.provideService(Proc, deps.proc),
        Effect.orElseSucceed((): BranchAgainst => "unread"),
      ),
    branchHead: (cwd, branch) =>
      git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], {
        timeoutMs: 10_000,
      }).pipe(
        Effect.map((out) => {
          const head = out.stdout.trim();
          return out.status === 0 && /^[0-9a-f]{40}$/.test(head) ? head : undefined;
        }),
        Effect.provideService(Proc, deps.proc),
        Effect.orElseSucceed(() => undefined),
      ),
    sessionCarry: carry,
    keptAsIs,
    markUntrusted: (cwd) =>
      Effect.try({
        try: () => markUntrustedWorktree(cwd),
        catch: () =>
          new InvalidState({ message: `Its folder here, ${cwd}, couldn't be marked untrusted.` }),
      }),
    forThread: (thread) =>
      localMoveEnd({
        ...deps,
        prefer: thread.projectId,
        heldHere: heldOf(thread)
          .filter((held) => isLocalHost({ hostId: held.fromHost }))
          .flatMap((held) => held.folders),
        ...(leftHereOf(thread) === undefined ? {} : { leftHere: leftHereOf(thread)! }),
      }),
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
 * The user trusts the folders a move brought to this computer (`thread.trustFolder`): the mark
 * goes from each folder itself and from the thread's record, and an idle session is put to rest
 * so its next one loads the folder's own settings.
 */
export const trustArrived = (
  runtimes: Pick<ThreadRuntimesShape, "updateThread" | "restSession">,
  thread: Thread,
): Effect.Effect<void, InvalidState | ThreadNotFound> =>
  Effect.gen(function* () {
    if (!arrivedUntrusted(thread))
      return yield* new InvalidState({
        message:
          "Only a folder a move brought to this computer is trusted here; a fork's pull request stays untrusted.",
        threadId: thread.id,
      });
    const arrived = thread.relocated?.arrived ?? [];
    for (const folder of [thread.checkout, ...(thread.extraCheckouts ?? [])])
      if (isLocalHost(folder) && folder.untrusted === true && arrived.includes(folder.path))
        trustWorktree(folder.path);
    yield* runtimes.updateThread(thread.id, withArrivedTrusted);
    yield* runtimes.restSession(thread.id);
  });

/**
 * What a provider that takes a worker's move up from this computer is owed
 * (`ThreadRelocated.handOver` with `up`): the one branch Gram made for its main folder, by
 * repository, at the commit this computer last knew it at the remote. Only a worktree branch Gram
 * itself created (`Checkout.branchMade`), never an untrusted folder's (a fork's pull request
 * head), a main checkout's or a branch that was there before Gram made the folder, which may be
 * anyone's; and only while every move of its remote-tracking ref was this computer's own push,
 * the newest to that commit, and the commit is in this computer's branch (`remoteTip`). A branch
 * a fetch ever touched is never named, so someone else's commits can't reach it by that way.
 * None for a branch never pushed: no machine owns it, so the new machine makes it as its own.
 */
export const upHandOverOf = (
  source: MoveEnd,
  folder: Checkout,
  from: string,
): Effect.Effect<NonNullable<ThreadRelocated["handOver"]> | undefined> =>
  Effect.gen(function* () {
    const repository =
      folder.cloneIdentity === undefined ? undefined : repositoryOfIdentity(folder.cloneIdentity);
    const made =
      folder.kind === "worktree" && folder.untrusted !== true && folder.branchMade === true;
    if (
      !made ||
      folder.cloneIdentity === undefined ||
      repository === undefined ||
      folder.branch === undefined ||
      source.remoteTip === undefined
    )
      return undefined;
    const head = yield* source.remoteTip(folder.path, folder.branch, folder.cloneIdentity);
    if (head === undefined) return undefined;
    return { machine: from, up: true, branches: [{ repository, branch: folder.branch, head }] };
  });
