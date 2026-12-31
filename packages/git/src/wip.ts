import { errnoCode } from "@gram/contracts";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import * as Effect from "effect/Effect";
import { headOid, readRef, repoTopOrFail, run } from "./checkpoint-git.ts";
import { IDENTITY_ENV, isValidCheckpointId, writeWorktreeTree } from "./checkpoints.ts";
import { CheckpointError } from "./errors.ts";
import { git, gitFailMsg } from "./exec.ts";
import {
  excludeWorktreesFolder,
  ownStatus,
  worktreeInTheWay,
  worktreeLinks,
} from "./own-worktrees.ts";
import { samePath } from "./paths.ts";
import { MAX_DIFF_READ_BYTES, parseGitDiffCapped, type DiffFile, withinViewCap } from "./diff.ts";
import { localBaseRef } from "./refs.ts";
import { remoteGit } from "./remote-git.ts";
import { carrierRefused, carryWip, workflowRefused, workflowUnsaved } from "./wip-carry.ts";
import {
  carriedBy,
  fail,
  isAncestor,
  isPushRemote,
  keptAt,
  network,
  networkGit,
  OID,
  QUIET,
  remoteRef,
  WIP_PUSH_PROTOCOLS,
  type WipKept,
} from "./wip-kept.ts";

import {
  fetchedRef,
  isOwnWipRef,
  isWipRefOf,
  leaseRef,
  WIP_REF_PREFIX,
  wipRef,
  withoutFolder,
} from "./wip-refs.ts";

export { isWipRefOf, WIP_NAMESPACE_ENV, WIP_REF_PREFIX, wipRef } from "./wip-refs.ts";
export { isWorkflowUnsaved, workflowRefused } from "./wip-carry.ts";
export { fetchKeptCommit, isPushRemote, WIP_PUSH_PROTOCOLS, type WipKept } from "./wip-kept.ts";

/** Why a push left the remote's ref as it was: it holds work this folder didn't come from. */
export const WIP_LEASE_REFUSED =
  "The thread's work saved at the remote didn't come from this folder, so it wasn't replaced: this folder's work is kept here only.";

export interface WipSnapshot {
  readonly ref: string;
  /** The commit the ref now names: HEAD itself when nothing is uncommitted. */
  readonly commit: string;
  /** Whether the working tree held anything HEAD doesn't. */
  readonly uncommitted: boolean;
  /**
   * The commit the ref named in this repository before, when it named another: what this
   * repository last kept or put back of the thread, which the working tree has moved on from.
   * Absent, as `lease` is, while work fetched for this folder hasn't been put back in it: what the
   * remote holds is then not known to be in any folder.
   */
  readonly previous?: string;
  /**
   * The commit the remote's ref must name for the push to replace it: what this repository last
   * kept or put back there. Absent: the remote must have no such ref.
   */
  readonly lease?: string;
  /** The commit that carried this very snapshot to the remote before (`carryWip`), when one did. */
  readonly carrier?: string;
}

const carriedHere = (top: string, threadId: string, oid: string) =>
  carriedBy(top, threadId, oid).pipe(Effect.orElseSucceed(() => undefined));

const ownSaves = (top: string, ref: string, kept: string | undefined) =>
  Effect.gen(function* () {
    const notPutBack = (yield* readRef(top, fetchedRef(ref))).kind === "commit";
    if (notPutBack) return { lease: undefined, previous: undefined };
    const lease = yield* readRef(top, leaseRef(ref));
    return { lease: lease.kind === "commit" ? lease.oid : kept, previous: kept };
  });

/**
 * Notes, before a folder that isn't there is made again, that its last save hasn't been put back in
 * it: whatever fails from here on, a folder made there without that save can't take it for its own
 * (`ownSaves`). `restoreWip` lifts it. Nothing is noted where nothing was saved, nor for a folder
 * last seen `caughtUpAt` that commit: its branch held all of it, and an older save is out of date.
 */
export const noteNotPutBack = (
  repo: string,
  threadId: string,
  folder: string,
  caughtUpAt?: string,
) =>
  Effect.gen(function* () {
    const top = yield* repoTopOrFail(repo);
    const ref = wipRef(threadId, folder);
    const seen = yield* readRef(top, ref);
    if (seen.kind === "commit" && seen.oid === caughtUpAt) return;
    const { lease } = yield* ownSaves(top, ref, seen.kind === "commit" ? seen.oid : undefined);
    if (lease !== undefined) yield* run(top, ["update-ref", "--no-deref", fetchedRef(ref), lease]);
  });

/**
 * Points the thread's ref of `folder` (`wipRef`) at the working tree as it is: HEAD when nothing is
 * uncommitted, otherwise a commit of the tree on top of HEAD. A tree already kept under the ref on
 * the same HEAD keeps its commit, so a repeat pushes nothing new. Without `folder`, the thread's
 * one ref (`refs/gram/wip/<thread>`), as a thread moved to another server is bundled under.
 */
export const snapshotWip = (repo: string, threadId: string, folder?: string) =>
  Effect.gen(function* () {
    if (!isValidCheckpointId(threadId)) return yield* fail("invalid thread id");
    const top = yield* repoTopOrFail(repo);
    const ref = wipRef(threadId, folder);
    const tree = yield* writeWorktreeTree(top);
    const head = yield* headOid(top);
    const treeOf = (commit: string) =>
      run(top, ["rev-parse", "--verify", `${commit}^{tree}`]).pipe(
        Effect.map((out) => out.stdout.trim()),
      );
    const uncommitted = head === undefined || (yield* treeOf(head)) !== tree;
    let commit = head;
    const kept = yield* readRef(top, ref);
    if (uncommitted || commit === undefined) {
      const parents =
        kept.kind === "commit"
          ? (yield* run(top, ["rev-list", "--parents", "-n", "1", kept.oid])).stdout
              .trim()
              .split(" ")
              .slice(1)
          : undefined;
      const same =
        kept.kind === "commit" &&
        (yield* treeOf(kept.oid)) === tree &&
        (head === undefined ? parents?.length === 0 : parents?.length === 1 && parents[0] === head);
      commit =
        same && kept.kind === "commit"
          ? kept.oid
          : (yield* run(
              top,
              [
                "commit-tree",
                tree,
                ...(head === undefined ? [] : ["-p", head]),
                "-m",
                `work in progress ${threadId}`,
              ],
              IDENTITY_ENV,
            )).stdout.trim();
    }
    const { lease, previous } = yield* ownSaves(
      top,
      ref,
      kept.kind === "commit" ? kept.oid : undefined,
    );
    const carried = lease === undefined ? undefined : yield* carriedHere(top, threadId, lease);
    yield* run(top, ["update-ref", "--no-deref", ref, commit]);
    return {
      ref,
      commit,
      uncommitted,
      ...(previous !== undefined && previous !== commit ? { previous } : {}),
      ...(lease === undefined ? {} : { lease }),
      ...(lease === undefined || carried !== commit ? {} : { carrier: lease }),
    } satisfies WipSnapshot;
  });

const threadOfWipRef = (ref: string): string | undefined => {
  const prefix = `${WIP_REF_PREFIX}/`;
  if (ref.slice(0, prefix.length) !== prefix) return undefined;
  const rest = withoutFolder(ref).slice(prefix.length).split("/");
  const id = rest.at(-1) ?? "";
  if (rest.length > 2 || !isValidCheckpointId(id)) return undefined;
  return rest.length === 1 || isWipRefOf(ref, id) ? id : undefined;
};

/**
 * Pushes `commit` to `remote` as the thread's work-in-progress ref, replacing what the remote kept
 * under it only while that is the snapshot's lease (`WipSnapshot.lease`), or nothing with none.
 * A remote holding other work is left as it is, and the push fails with `WIP_LEASE_REFUSED`;
 * unless the remote has no such ref any more, or one the commit holds, which is replaced, since
 * that loses nothing. A push that took becomes the repository's lease. Only that ref is
 * written, whatever the user's config says of tags, submodules and signing; no pre-push hook runs,
 * since nothing a person reviews is published, and credentials are never prompted for. Only over
 * `protocols` (`GIT_ALLOW_PROTOCOL`), so a remote can't name a helper to run. Answers the commit
 * the remote's ref names: the snapshot's, or, with `carry`, the one that takes it to a remote that
 * refuses the workflow files its branch fell behind on (`carryWip`).
 */
export const pushWip = (
  repo: string,
  snapshot: WipSnapshot,
  remote = "origin",
  protocols: string = WIP_PUSH_PROTOCOLS,
  options: { readonly carry?: boolean } = {},
) =>
  Effect.gen(function* () {
    if (!isPushRemote(remote)) return yield* fail("invalid remote");
    const thread = threadOfWipRef(snapshot.ref);
    if (thread === undefined || !OID.test(snapshot.commit))
      return yield* fail("not a work-in-progress snapshot");
    if (snapshot.lease !== undefined && !OID.test(snapshot.lease))
      return yield* fail("not a work-in-progress snapshot");
    const top = yield* repoTopOrFail(repo);
    let commit = (options.carry === true ? snapshot.carrier : undefined) ?? snapshot.commit;
    let held = snapshot.lease;
    const push = (lease: string | undefined) =>
      networkGit(
        remoteGit(
          top,
          [
            "push",
            "--no-verify",
            "--no-follow-tags",
            "--no-signed",
            "--recurse-submodules=no",
            `--force-with-lease=${snapshot.ref}:${lease ?? ""}`,
            "--end-of-options",
            remote,
            `${commit}:${snapshot.ref}`,
          ],
          network(protocols),
        ),
      );
    let out = yield* push(held);
    if (out.status !== 0 && /\(stale info\)/.test(`${out.stdout}\n${out.stderr}`)) {
      const theirs = yield* remoteRef(top, remote, snapshot.ref, protocols);
      const work =
        theirs === undefined ? undefined : ((yield* carriedHere(top, thread, theirs)) ?? theirs);
      if (
        work !== undefined &&
        work !== snapshot.commit &&
        !(yield* isAncestor(top, work, snapshot.commit))
      )
        return yield* fail(WIP_LEASE_REFUSED);
      held = theirs;
      out = yield* push(held);
    }
    const refused = out.status === 0 ? undefined : workflowRefused(out.stderr);
    if (refused !== undefined && options.carry === true) {
      const carrier = yield* carryWip(top, thread, snapshot.commit, remote, protocols);
      if (carrier === undefined) return yield* fail(workflowUnsaved(refused));
      commit = carrier;
      out = yield* push(held);
      const again = out.status === 0 ? undefined : workflowRefused(out.stderr);
      if (again !== undefined) return yield* fail(carrierRefused(again));
    }
    if (out.status !== 0) return yield* fail(gitFailMsg(out, "git push failed"));
    yield* run(top, ["update-ref", "--no-deref", leaseRef(snapshot.ref), commit]);
    yield* run(top, ["update-ref", "--no-deref", "-d", fetchedRef(snapshot.ref)]);
    return commit;
  });

/**
 * Fetches what `remote` kept of the thread into the repository at `repo`, under the same hidden
 * ref, and says what it holds; `undefined` when the remote kept nothing. Only that ref is fetched:
 * no tags, no submodules, and only over `protocols`. A commit this module made on top of the
 * branch (`snapshotWip`'s, by its message, its committer and its single parent) holds uncommitted
 * files; any other is the branch's own tip, kept as it was. The ref here names the work itself,
 * never the commit that carried it (`carryWip`), and is written only once the fetch is noted as
 * not put back yet.
 *
 * Whoever can push to the remote can write the ref. Given `expected`, the commit a stop said it
 * kept, the remote's ref must name exactly that commit: any other is refused, before anything of
 * it is fetched.
 *
 * `from` reads the thread's work from another host's ref of it (`refs/gram/wip/<name>/<thread>`),
 * as one written on another Gram's machine is when the thread moved here, or from this host's ref
 * of it from before each folder had its own; it must be a ref of that thread (`isWipRefOf`).
 * Unset, the ref is this host's own of `folder` (`wipRef`).
 */
export const fetchWip = (
  repo: string,
  threadId: string,
  remote = "origin",
  protocols: string = WIP_PUSH_PROTOCOLS,
  expected?: string,
  from?: string,
  folder?: string,
) =>
  Effect.gen(function* () {
    if (!isValidCheckpointId(threadId)) return yield* fail("invalid thread id");
    if (!isPushRemote(remote)) return yield* fail("invalid remote");
    if (expected !== undefined && !OID.test(expected)) return yield* fail("invalid commit");
    if (from !== undefined && !isWipRefOf(from, threadId)) return yield* fail("invalid ref");
    const top = yield* repoTopOrFail(repo);
    const ref = from ?? wipRef(threadId, folder);
    const theirs = yield* remoteRef(top, remote, ref, protocols);
    if (theirs === undefined) return undefined;
    const unexpected = `${ref} at the remote isn't the commit the stop kept, so nothing of it was put back`;
    if (expected !== undefined && theirs !== expected) return yield* fail(unexpected);
    const noted = yield* readRef(top, fetchedRef(ref));
    const fetched = yield* networkGit(
      remoteGit(
        top,
        [
          ...QUIET,
          "fetch",
          "--quiet",
          "--no-tags",
          "--recurse-submodules=no",
          "--no-write-fetch-head",
          "--end-of-options",
          remote,
          `+${ref}:${fetchedRef(ref)}`,
        ],
        network(protocols),
      ),
    );
    if (fetched.status !== 0) return yield* fail(gitFailMsg(fetched, "git fetch failed"));
    const arrived = yield* readRef(top, fetchedRef(ref));
    if (arrived.kind !== "commit")
      return yield* fail(arrived.kind === "refused" ? arrived.message : `${ref} didn't arrive`);
    if (expected !== undefined && arrived.oid !== expected) {
      const before =
        noted.kind === "commit" ? [fetchedRef(ref), noted.oid] : ["-d", fetchedRef(ref)];
      yield* run(top, ["update-ref", "--no-deref", ...before]);
      return yield* fail(unexpected);
    }
    const kept = yield* keptAt(top, threadId, ref, arrived.oid);
    yield* run(top, ["update-ref", "--no-deref", ref, kept.commit]);
    if (!isOwnWipRef(ref, threadId))
      yield* run(top, ["update-ref", "--no-deref", "-d", fetchedRef(ref)]);
    return kept;
  });

const isBranchName = (top: string, branch: string) =>
  git(top, ["check-ref-format", "--branch", branch]).pipe(
    Effect.map((named) => named.status === 0 && !branch.startsWith("-")),
    Effect.mapError((e) => new CheckpointError({ message: e.message })),
  );

/**
 * Fetches the tip of `branch` at `remote` into the repository at `repo` and says what it is, as
 * work kept with nothing uncommitted; `undefined` when the remote has no such branch. For a thread
 * whose branch at the remote held everything, so that no ref was kept of it. Only that branch is
 * fetched: no tags, no submodules, and only over `protocols`. No local branch is made or moved.
 */
export const fetchBranchTip = (
  repo: string,
  branch: string,
  remote = "origin",
  protocols: string = WIP_PUSH_PROTOCOLS,
  expected?: string,
) =>
  Effect.gen(function* () {
    if (!isPushRemote(remote)) return yield* fail("invalid remote");
    if (expected !== undefined && !OID.test(expected)) return yield* fail("invalid commit");
    const top = yield* repoTopOrFail(repo);
    if (!(yield* isBranchName(top, branch))) return yield* fail("invalid branch");
    const ref = `refs/heads/${branch}`;
    const tip = yield* remoteRef(top, remote, ref, protocols);
    if (tip === undefined) return undefined;
    if (expected !== undefined && tip !== expected)
      return yield* fail(`${ref} at the remote is not the commit that was kept`);
    const fetched = yield* networkGit(
      remoteGit(
        top,
        [
          ...QUIET,
          "fetch",
          "--quiet",
          "--no-tags",
          "--recurse-submodules=no",
          "--no-write-fetch-head",
          "--end-of-options",
          remote,
          ref,
        ],
        network(protocols),
      ),
    );
    if (fetched.status !== 0) return yield* fail(gitFailMsg(fetched, "git fetch failed"));
    if ((yield* readRef(top, tip)).kind !== "commit") return yield* fail(`${ref} didn't arrive`);
    return { ref, commit: tip, head: tip, uncommitted: false } satisfies WipKept;
  });

export interface WipRestored {
  /**
   * `branch` was here already with commits made after the work was kept, and nothing was
   * uncommitted in what was kept: the branch is checked out as it is here, which holds it all.
   */
  readonly ahead: boolean;
}

export interface RestoreOptions {
  /**
   * A working tree of the same repository that gives `branch` up when it is on it with no changes
   * of its own: its HEAD is detached where it is, so nothing in it changes. For the clone a host
   * keeps to make worktrees from, which a fresh clone leaves on the default branch.
   */
  readonly release?: string;
}

const refuseSparse = (top: string) =>
  Effect.gen(function* () {
    const sparse = yield* git(top, ["config", "--type=bool", "--get", "core.sparseCheckout"]).pipe(
      Effect.map((out) => out.status === 0 && out.stdout.trim() === "true"),
      Effect.mapError((e) => new CheckpointError({ message: e.message })),
    );
    if (sparse)
      return yield* fail(
        `${top} is a sparse checkout, so not every kept file would be written: nothing was put back`,
      );
  });

const onlyRemoteCommits = (top: string, tip: string, base: string) =>
  run(top, ["rev-list", "--count", tip, "--not", base, "--remotes"]).pipe(
    Effect.map((out) => out.stdout.trim() === "0"),
  );

const dropIfEmpty = (dir: string) => {
  try {
    fs.rmdirSync(dir);
  } catch {
    return;
  }
};

export const restoreWip = (
  repo: string,
  kept: WipKept,
  branch?: string,
  options: RestoreOptions = {},
) =>
  Effect.gen(function* () {
    const top = yield* repoTopOrFail(repo);
    const head = kept.head;
    if (head === undefined)
      return yield* fail("the work was kept before the repository had a commit");
    if (branch !== undefined && !(yield* isBranchName(top, branch)))
      return yield* fail("invalid branch");
    yield* refuseSparse(top);
    const finish = (at: string, again: boolean) =>
      Effect.gen(function* () {
        const index = again
          ? yield* git(top, ["write-tree"]).pipe(
              Effect.map((out) => (out.status === 0 ? out.stdout.trim() : undefined)),
              Effect.mapError((e) => new CheckpointError({ message: e.message })),
            )
          : undefined;
        const left =
          !again ||
          (index !== undefined &&
            index ===
              (yield* run(top, [
                "rev-parse",
                "--verify",
                "--quiet",
                `${kept.commit}^{tree}`,
              ])).stdout.trim());
        if (kept.uncommitted && left) yield* run(top, [...QUIET, "reset", "--quiet", at, "--"]);
        const thread = threadOfWipRef(kept.ref);
        if (thread !== undefined && isOwnWipRef(kept.ref, thread)) {
          if (!again || (yield* readRef(top, leaseRef(kept.ref))).kind !== "commit")
            yield* run(top, [
              "update-ref",
              "--no-deref",
              leaseRef(kept.ref),
              kept.carrier ?? kept.commit,
            ]);
          yield* run(top, ["update-ref", "--no-deref", "-d", fetchedRef(kept.ref)]);
        }
      });
    let release: string | undefined;
    if (branch !== undefined) {
      const listed = (yield* run(top, ["worktree", "list", "--porcelain", "-z"])).stdout.split(
        "\0\0",
      );
      for (const entry of listed) {
        const fields = entry.split("\0");
        const at = fields.find((field) => field.startsWith("worktree "))?.slice(9);
        if (at === undefined || !fields.includes(`branch refs/heads/${branch}`)) continue;
        if (samePath(at, top)) continue;
        const gives =
          options.release !== undefined &&
          samePath(at, options.release) &&
          (yield* ownStatus(at)) === "";
        if (!gives) return yield* fail(`${branch} is checked out in ${at}`);
        release = at;
      }
    }
    const current = kept.uncommitted ? yield* headOid(top) : undefined;
    const on =
      current === undefined
        ? false
        : branch === undefined ||
          (yield* git(top, ["symbolic-ref", "--quiet", "HEAD"]).pipe(
            Effect.map((out) => out.status === 0 && out.stdout.trim() === `refs/heads/${branch}`),
            Effect.orElseSucceed(() => false),
          ));
    if (
      on &&
      current !== undefined &&
      (current === head || (yield* isAncestor(top, head, current))) &&
      (yield* writeWorktreeTree(top)) ===
        (yield* run(top, [
          "rev-parse",
          "--verify",
          "--quiet",
          `${kept.commit}^{tree}`,
        ])).stdout.trim()
    ) {
      yield* finish(current, true);
      return { ahead: current !== head } satisfies WipRestored;
    }
    if ((yield* ownStatus(top)) !== "")
      return yield* fail(`${top} has changes of its own, so nothing was put back over them`);
    const inTheWay = yield* worktreeInTheWay(top, [head, kept.commit]);
    if (inTheWay !== undefined)
      return yield* fail(
        `the kept work has files where another worktree is (${inTheWay}), so nothing was put back over it`,
      );
    let ahead = false;
    if (branch !== undefined) {
      const here = yield* readRef(top, `refs/heads/${branch}`);
      if (here.kind === "refused") return yield* fail(here.message);
      if (
        here.kind === "commit" &&
        here.oid !== head &&
        !(yield* isAncestor(top, here.oid, head))
      ) {
        ahead = !kept.uncommitted && (yield* isAncestor(top, head, here.oid));
        if (!ahead && !(yield* onlyRemoteCommits(top, here.oid, head)))
          return yield* fail(
            `${branch} is here already with commits the kept work doesn't hold, so it was not moved and nothing was put back`,
          );
      }
    }
    if (release !== undefined)
      yield* run(release, [...QUIET, "checkout", "--quiet", "--detach", "HEAD", "--"]);
    yield* run(top, [
      ...QUIET,
      "checkout",
      "--quiet",
      ...(branch === undefined ? ["--detach", head] : ahead ? [branch] : ["-B", branch, head]),
      "--",
    ]);
    if (kept.uncommitted) yield* run(top, [...QUIET, "read-tree", "--reset", "-u", kept.commit]);
    for (const link of yield* worktreeLinks(top)) dropIfEmpty(nodePath.join(top, link));
    yield* finish(head, false);
    return { ahead } satisfies WipRestored;
  });

/**
 * Clears the working tree at `repo` for `restoreWip` to put `kept` back over, losing nothing: what
 * it holds that HEAD doesn't (gitignore honoured), and commits on `branch` the kept work doesn't
 * hold, go on the new branch `aside` first, and HEAD is left detached at it. Ignored files stay as
 * they are. A working tree exactly as `left` holds it (the work as it was when it left, which the
 * kept work carried on from) has nothing of its own. Answers `aside` when anything went on it, and
 * nothing when the folder held nothing of its own.
 */
export const setAsideFor = (
  repo: string,
  kept: WipKept,
  branch: string | undefined,
  aside: string,
  left?: string,
) =>
  Effect.gen(function* () {
    const top = yield* repoTopOrFail(repo);
    if (kept.head === undefined)
      return yield* fail("the work was kept before the repository had a commit");
    if (!(yield* isBranchName(top, aside))) return yield* fail("invalid branch");
    if (branch !== undefined && !(yield* isBranchName(top, branch)))
      return yield* fail("invalid branch");
    if (left !== undefined && !OID.test(left)) return yield* fail("invalid commit");
    yield* refuseSparse(top);
    const head = yield* headOid(top);
    const tree = yield* writeWorktreeTree(top);
    const treeOf = (commit: string) =>
      run(top, ["rev-parse", "--verify", "--quiet", `${commit}^{tree}`]).pipe(
        Effect.map((out) => out.stdout.trim()),
      );
    const dirty = head === undefined || (yield* treeOf(head)) !== tree;
    const asLeft = dirty && left !== undefined && (yield* treeOf(left)) === tree;
    const own = dirty && !asLeft;
    const tip = branch === undefined ? undefined : yield* readRef(top, `refs/heads/${branch}`);
    if (tip?.kind === "refused") return yield* fail(tip.message);
    const diverged =
      tip?.kind === "commit" &&
      tip.oid !== kept.head &&
      !(yield* isAncestor(top, tip.oid, kept.head)) &&
      (kept.uncommitted || !(yield* isAncestor(top, kept.head, tip.oid)));
    const stray =
      head !== undefined &&
      head !== kept.head &&
      !(yield* isAncestor(top, head, kept.head)) &&
      (yield* run(top, [
        "for-each-ref",
        "--contains",
        head,
        "refs/heads",
        "refs/tags",
      ])).stdout.trim() === "";
    if (!dirty && !diverged && !stray) return undefined;
    if (diverged && tip?.kind === "commit" && head !== tip.oid)
      return yield* fail(`${branch} has commits of its own in another folder`);
    if (diverged && branch !== undefined) {
      const listed = (yield* run(top, ["worktree", "list", "--porcelain", "-z"])).stdout.split(
        "\0\0",
      );
      for (const entry of listed) {
        const fields = entry.split("\0");
        const at = fields.find((field) => field.startsWith("worktree "))?.slice(9);
        if (
          at !== undefined &&
          !samePath(at, top) &&
          fields.includes(`branch refs/heads/${branch}`)
        )
          return yield* fail(`${branch} is checked out in ${at}`);
      }
    }
    const putAside = own || diverged || stray;
    if (putAside && (yield* readRef(top, `refs/heads/${aside}`)).kind !== "missing")
      return yield* fail(`${aside} is a branch here already`);
    const at = own
      ? (yield* run(
          top,
          [
            "commit-tree",
            tree,
            ...(head === undefined ? [] : ["-p", head]),
            "-m",
            "Put aside before a thread's work came back",
          ],
          IDENTITY_ENV,
        )).stdout.trim()
      : asLeft
        ? left
        : head!;
    if (putAside) yield* run(top, ["update-ref", `refs/heads/${aside}`, own ? at : head!, ""]);
    yield* run(top, ["update-ref", "--no-deref", "HEAD", at]);
    yield* run(top, [...QUIET, "read-tree", "--reset", at]);
    if (diverged && tip?.kind === "commit")
      yield* run(top, ["update-ref", `refs/heads/${branch}`, kept.head, tip.oid]);
    return putAside ? aside : undefined;
  });

const isFree = (dir: string): boolean => {
  try {
    return fs.lstatSync(dir).isDirectory() && fs.readdirSync(dir).length === 0;
  } catch (error) {
    return errnoCode(error) === "ENOENT";
  }
};

/**
 * A worktree of the repository at `repo` made at `dir`, where nothing is yet but perhaps an empty
 * folder, with the kept work put back in it (`restoreWip`). One that can't be finished is removed
 * again, so a folder is there only with the work in it. The repository's own working tree gives
 * `branch` up when it is on it with no changes (`RestoreOptions.release`).
 */
export const restoreWipWorktree = (repo: string, dir: string, kept: WipKept, branch?: string) =>
  Effect.gen(function* () {
    const top = yield* repoTopOrFail(repo);
    if (kept.head === undefined)
      return yield* fail("the work was kept before the repository had a commit");
    if (dir.startsWith("-") || !isFree(dir)) return yield* fail(`${dir} is there already`);
    yield* run(top, ["worktree", "prune"]);
    const common = yield* run(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    yield* Effect.try(() => excludeWorktreesFolder(common.stdout.trim())).pipe(Effect.ignore);
    yield* run(top, [...QUIET, "worktree", "add", "--quiet", "--detach", dir, kept.head]);
    return yield* restoreWip(dir, kept, branch, { release: top }).pipe(
      Effect.onError(() =>
        git(top, ["worktree", "remove", "--force", dir]).pipe(
          Effect.ignore,
          Effect.andThen(Effect.sync(() => fs.rmSync(dir, { recursive: true, force: true }))),
          Effect.andThen(git(top, ["worktree", "prune"]).pipe(Effect.ignore)),
        ),
      ),
    );
  });

/**
 * Whether the branch at `remote` holds everything `snapshot` does: nothing is uncommitted, HEAD is
 * on a branch, and the remote's branch of that name is at the same commit, asked of the remote
 * itself rather than read from a remote-tracking ref that may be stale.
 */
export const wipCaughtUp = (
  repo: string,
  snapshot: WipSnapshot,
  remote = "origin",
  protocols: string = WIP_PUSH_PROTOCOLS,
) =>
  Effect.gen(function* () {
    if (snapshot.uncommitted || !isPushRemote(remote)) return false;
    const top = yield* repoTopOrFail(repo);
    const branch = yield* git(top, ["symbolic-ref", "--quiet", "HEAD"]).pipe(
      Effect.mapError((e) => new CheckpointError({ message: e.message })),
    );
    const name = branch.stdout.trim();
    if (branch.status !== 0 || !name.startsWith("refs/heads/")) return false;
    return (yield* remoteRef(top, remote, name, protocols)) === snapshot.commit;
  });

/** What `dropWip` found of the ref at the remote: deleted, never there, or left as it is. */
export type WipDropped = "dropped" | "absent" | "left";

/** What holds a thread's work now, so that its ref may go. */
export interface WipHeld {
  /** A commit known to be safe at the remote: its branch's tip there. */
  readonly by: string;
  /** Commits this repository kept of the thread before, which its working tree moved on from. */
  readonly also?: ReadonlyArray<string>;
}

/**
 * Deletes the thread's work-in-progress ref of `folder` (`wipRef`) at `remote` and here. A remote
 * that has no such ref is as wanted. Only that ref is deleted, and only while it still names the
 * commit it was seen at.
 *
 * Another machine (or, for the thread's one ref from before, another folder of the thread) may
 * have written it. Given `held`, the remote's ref goes only when deleting it loses nothing: it
 * names `held.by`, one of `held.also`, or a commit here that `held.by` contains. Anything else is
 * `left`: it may be work only that ref holds. Without `held` it is deleted whatever it names: for
 * a thread that is gone for good.
 */
export const dropWip = (
  repo: string,
  threadId: string,
  remote = "origin",
  protocols: string = WIP_PUSH_PROTOCOLS,
  held?: WipHeld,
  folder?: string,
) =>
  Effect.gen(function* () {
    if (!isValidCheckpointId(threadId)) return yield* fail("invalid thread id");
    if (!isPushRemote(remote)) return yield* fail("invalid remote");
    const top = yield* repoTopOrFail(repo);
    const ref = wipRef(threadId, folder);
    const theirs = yield* remoteRef(top, remote, ref, protocols);
    let dropped: WipDropped = "absent";
    if (theirs !== undefined) {
      const safe =
        held === undefined ||
        theirs === held.by ||
        (held.also ?? []).includes(theirs) ||
        (yield* isAncestor(top, theirs, held.by));
      if (safe) {
        const out = yield* networkGit(
          remoteGit(
            top,
            [
              "push",
              "--no-verify",
              "--no-follow-tags",
              "--no-signed",
              "--recurse-submodules=no",
              `--force-with-lease=${ref}:${theirs}`,
              "--end-of-options",
              remote,
              `:${ref}`,
            ],
            network(protocols),
          ),
        );
        if (out.status !== 0) return yield* fail(gitFailMsg(out, "git push failed"));
        dropped = "dropped";
      } else dropped = "left";
    }
    yield* run(top, ["update-ref", "--no-deref", "-d", ref]);
    if (dropped !== "left") {
      yield* run(top, ["update-ref", "--no-deref", "-d", leaseRef(ref)]);
      yield* run(top, ["update-ref", "--no-deref", "-d", fetchedRef(ref)]);
    }
    return dropped;
  });

/**
 * Whether the repository at `repo` holds the thread's work-in-progress ref of `folder`, or its one
 * ref from before without: read here, no remote asked.
 */
export const hasWip = (repo: string, threadId: string, folder?: string) =>
  Effect.gen(function* () {
    if (!isValidCheckpointId(threadId)) return false;
    const top = yield* repoTopOrFail(repo);
    return (yield* readRef(top, wipRef(threadId, folder))).kind === "commit";
  });

/** What a kept commit holds against the branch's base (`wipChanges`). */
export interface WipChanges {
  /** The ref the files are against; absent when there is none, and only HEAD's are against HEAD. */
  readonly base?: string;
  readonly files: ReadonlyArray<DiffFile>;
  /** Set when the diff was too large to list, or bodies were dropped to fit `maxBytes`. */
  readonly note?: string;
}

/**
 * The files `snapshot`'s commit changes against where its branch left its base (`base...commit`),
 * so what a save holds can be shown while its machine is away: the branch's commits and what wasn't
 * committed alike. With no base to go by, against HEAD, which is the uncommitted alone. Bodies
 * past `maxBytes` are dropped, the largest first, and those files noted `too large`.
 */
export const wipChanges = (repo: string, snapshot: Pick<WipSnapshot, "commit">, maxBytes: number) =>
  Effect.gen(function* () {
    if (!OID.test(snapshot.commit)) return yield* fail("invalid commit");
    const top = yield* repoTopOrFail(repo);
    const base = yield* localBaseRef(top);
    const head = yield* headOid(top);
    const range =
      base !== undefined
        ? [`${base}...${snapshot.commit}`]
        : head === undefined
          ? undefined
          : [head, snapshot.commit];
    if (range === undefined) return { files: [] } satisfies WipChanges;
    const out = yield* git(
      top,
      [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.mnemonicPrefix=false",
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "-M",
        ...range,
        "--",
      ],
      { maxOutputBytes: MAX_DIFF_READ_BYTES },
    ).pipe(Effect.mapError((e) => new CheckpointError({ message: e.message })));
    if (out.status !== 0) return yield* fail(gitFailMsg(out, "git diff failed"));
    const capped = parseGitDiffCapped(out.stdout, out.truncated);
    const files = withinViewCap(capped.files, maxBytes);
    const cut = files.some(
      (file, at) => file.note === "too large" && capped.files[at]?.note !== "too large",
    );
    const note =
      capped.note ?? (cut ? "The largest files are listed without their changes." : undefined);
    return {
      ...(base === undefined ? {} : { base }),
      files,
      ...(note === undefined ? {} : { note }),
    } satisfies WipChanges;
  });
