import { basename } from "node:path";
import * as Effect from "effect/Effect";
import { WorktreeError } from "./errors.ts";
import { git, type GitOptions, gitFailMsg } from "./exec.ts";
import { DEFAULT_BASES } from "./refs.ts";
import { fromGitPath } from "./paths.ts";
import { isValidGitRefCharset } from "./ref-format.ts";
import { remoteGit } from "./remote-git.ts";
import { parseWorktrees, worktreeCleanliness } from "./worktrees.ts";

const refused = (message: string) =>
  new WorktreeError({ reason: "invalidRequest", message, dirty: false });
const failed = (message: string) => new WorktreeError({ reason: "failed", message, dirty: false });
const toFailed = (error: { readonly message: string }) => failed(error.message);

const defaultIn = (listed: string): string | undefined =>
  /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(listed)?.[1];

const revision = (repoTop: string, rev: string) =>
  git(repoTop, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]).pipe(
    Effect.map((out) => (out.status === 0 ? out.stdout.trim() || undefined : undefined)),
    Effect.mapError(toFailed),
  );

const isIn = (repoTop: string, commit: string, tip: string) =>
  git(repoTop, ["merge-base", "--is-ancestor", commit, tip]).pipe(
    Effect.map((out) => out.status === 0),
    Effect.mapError(toFailed),
  );

const wasAtOrigin = (repoTop: string, remote: string, commit: string) =>
  git(repoTop, ["merge-base", "--fork-point", remote, commit]).pipe(
    Effect.map((out) => out.status === 0 && out.stdout.trim() === commit),
    Effect.mapError(toFailed),
  );

const checkoutsOf = (repoTop: string) =>
  Effect.gen(function* () {
    yield* Effect.ignore(git(repoTop, ["worktree", "prune"]));
    const out = yield* git(repoTop, ["worktree", "list", "--porcelain"]).pipe(
      Effect.mapError(toFailed),
    );
    if (out.status !== 0)
      return yield* failed(
        `couldn't read which branches are checked out: ${gitFailMsg(out, "git worktree list failed")}`,
      );
    return parseWorktrees(out.stdout).map((each) => ({ ...each, path: fromGitPath(each.path) }));
  });

/**
 * Makes a branch `origin` has ready for a worktree of its own: fetched, with the local branch of
 * that name, where there is one, at the same commit. Answers `origin/<branch>`, the base to make
 * the worktree with. Refused, changing no local branch: `origin`'s default branch, one it doesn't
 * have, one whose local commits aren't all in `origin`'s, and one checked out already, unless that
 * worktree is clean and at `origin`'s commit. With `ifThere`, one `origin` doesn't have is answered
 * with nothing instead, for a new branch.
 */
export const takeUpOriginBranch = (
  repoTop: string,
  branch: string,
  { ifThere = false, ...options }: GitOptions & { readonly ifThere?: boolean } = {},
) =>
  Effect.gen(function* () {
    if (!isValidGitRefCharset(branch) || branch.startsWith("-"))
      return yield* refused("branch must be a valid git branch name");
    const remoteAsk = (args: ReadonlyArray<string>) =>
      remoteGit(repoTop, ["-c", "credential.interactive=false", ...args], {
        tier: "network",
        ...options,
      }).pipe(Effect.mapError(toFailed));
    const head = `refs/heads/${branch}`;
    const listed = yield* remoteAsk([
      "ls-remote",
      "--symref",
      "--end-of-options",
      "origin",
      "HEAD",
      head,
    ]);
    if (listed.status !== 0)
      return yield* failed(
        `couldn't ask origin for ${branch}: ${gitFailMsg(listed, "git ls-remote failed")}`,
      );
    const byDefault = defaultIn(listed.stdout);
    if (
      byDefault === undefined ? DEFAULT_BASES.some((each) => each === branch) : byDefault === branch
    )
      return yield* refused(
        `${branch} is the default branch of ${basename(repoTop)}. A thread works on one of its own.`,
      );
    if (!listed.stdout.split("\n").some((line) => line.endsWith(`\t${head}`)))
      return ifThere ? undefined : yield* refused(`${branch} isn't a branch at origin`);

    const remote = `refs/remotes/origin/${branch}`;
    const fetched = yield* remoteAsk([
      "fetch",
      "--quiet",
      "--end-of-options",
      "origin",
      `+${head}:${remote}`,
    ]);
    const tip = yield* revision(repoTop, remote);
    if (fetched.status !== 0 || tip === undefined)
      return yield* failed(
        `couldn't fetch ${branch} from origin: ${gitFailMsg(fetched, "git fetch failed")}`,
      );

    const base = `origin/${branch}`;
    const checkouts = yield* checkoutsOf(repoTop);
    const holder = checkouts.find((each) => each.branch === branch);
    if (holder !== undefined) {
      const at = yield* revision(holder.path, "HEAD");
      const idle = holder !== checkouts[0] && (yield* worktreeCleanliness(holder.path)) === "clean";
      if (idle && at === tip) return base;
      if (idle && at !== undefined && (yield* isIn(repoTop, at, tip)))
        return yield* refused(
          `${branch} is checked out in ${holder.path} already, with nothing unsaved but behind origin. Remove that worktree and start again, or pull there and go on in it.`,
        );
      return yield* refused(
        `${branch} is checked out in ${holder.path} already. Go on there, or remove that worktree once its work is safe.`,
      );
    }
    const local = yield* revision(repoTop, head);
    if (local === undefined || local === tip) return base;
    if (!(yield* isIn(repoTop, local, tip)))
      return yield* refused(
        (yield* wasAtOrigin(repoTop, remote, local))
          ? `${branch} was rewritten at origin, and this machine still has it as it was. Delete the branch here to start from origin's.`
          : `${branch} has commits on this machine that aren't at origin. Push them first.`,
      );
    const moved = yield* git(repoTop, ["update-ref", head, tip, local]).pipe(
      Effect.mapError(toFailed),
    );
    if (moved.status !== 0)
      return yield* failed(
        `couldn't bring ${branch} up to origin's: ${gitFailMsg(moved, "git update-ref failed")}`,
      );
    return base;
  });
