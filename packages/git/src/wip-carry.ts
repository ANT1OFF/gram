import * as Effect from "effect/Effect";
import { readRef, run, tempIndex } from "./checkpoint-git.ts";
import { IDENTITY_ENV } from "./checkpoints.ts";
import { git, gitFailMsg } from "./exec.ts";
import { remoteGit } from "./remote-git.ts";
import { carriedSubject, fail, network, networkGit, QUIET, remoteRef } from "./wip-kept.ts";

const WORKFLOWS = ".github/workflows";

const REFUSED =
  /refusing to allow .{1,200}? to create or update workflow `([^`\n]{1,300})` without `workflows?`/;

/**
 * The workflow file a push was refused for: GitHub takes no push from an app or a token without
 * its workflow permission when the pushed commit's workflow files are not the default branch's as
 * they are now, whoever changed them. So a branch that only fell behind is refused too.
 */
export const workflowRefused = (said: string): string | undefined => REFUSED.exec(said)?.[1];

const WORKFLOW_UNSAVED = "This work isn't saved: GitHub doesn't take it from Gram, as ";

/** Why work GitHub refused for `path` isn't saved, for the person whose it is. */
export const workflowUnsaved = (path: string): string =>
  `${WORKFLOW_UNSAVED}it changes a workflow file (${path}), or Gram can't tell that it doesn't. It is on this machine alone. Push it yourself, or give it the default branch's workflow files as they are now, and it is saved again.`;

/** Why work isn't saved that GitHub refused with the default branch's own workflow files in it. */
export const carrierRefused = (path: string): string =>
  `${WORKFLOW_UNSAVED}it refused the default branch's own workflow files too (${path}), which may have changed just then. It is on this machine alone. The next save tries again; if that fails too, merge the default branch into it or push it yourself.`;

/** Whether a keep's note is `workflowUnsaved`'s or `carrierRefused`'s. */
export const isWorkflowUnsaved = (note: string): boolean => note.startsWith(WORKFLOW_UNSAVED);

const treeAt = (top: string, commit: string) =>
  run(top, ["ls-tree", "--full-tree", commit, "--", WORKFLOWS]).pipe(
    Effect.map((out) => out.stdout.trim().split(/\s+/)[2] ?? ""),
  );

/**
 * A commit that takes the thread's work, `commit`, to a remote that refuses it for workflow files
 * its branch only fell behind on: on top of the work, which stays its parent as it is, with the
 * default branch's own workflow files in place of the old ones. `undefined` when the thread changed
 * a workflow file itself, in what it holds now or in any commit of its own, or when that can't be
 * told from the history: nothing is made to look like the default branch's that isn't. A merge
 * counts as the thread's when it has a workflow file as none of its parents do. Fails when the
 * remote couldn't be asked or git couldn't read the work, which is no word on what it changed.
 */
export const carryWip = (
  top: string,
  threadId: string,
  commit: string,
  remote: string,
  protocols: string,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const main = yield* remoteRef(top, remote, "HEAD", protocols);
      if (main === undefined) return undefined;
      if ((yield* readRef(top, main)).kind !== "commit") {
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
              "HEAD",
            ],
            network(protocols),
          ),
        );
        if (fetched.status !== 0) return yield* fail(gitFailMsg(fetched, "git fetch failed"));
      }
      const parted = yield* networkGit(git(top, ["merge-base", commit, main]));
      if (parted.status === 1) return undefined;
      if (parted.status !== 0) return yield* fail(gitFailMsg(parted, "git merge-base failed"));
      const base = parted.stdout.trim();
      if ((yield* treeAt(top, commit)) !== (yield* treeAt(top, base))) return undefined;
      const own = yield* run(top, [
        "-c",
        "log.showRoot=true",
        "log",
        "--format=",
        "--name-only",
        "--no-renames",
        "--full-history",
        "-c",
        commit,
        `^${main}`,
        "--",
        WORKFLOWS,
      ]);
      if (own.stdout.trim() !== "") return undefined;
      const env = { GIT_INDEX_FILE: yield* tempIndex };
      yield* run(top, ["read-tree", commit], env);
      yield* run(
        top,
        ["rm", "-r", "--quiet", "--cached", "--force", "--ignore-unmatch", "--", WORKFLOWS],
        env,
      );
      const theirs = yield* treeAt(top, main);
      if (theirs !== "") yield* run(top, ["read-tree", `--prefix=${WORKFLOWS}/`, theirs], env);
      const tree = (yield* run(top, ["write-tree"], env)).stdout.trim();
      return (yield* run(
        top,
        ["commit-tree", tree, "-p", commit, "-m", carriedSubject(threadId)],
        IDENTITY_ENV,
      )).stdout.trim();
    }),
  );
