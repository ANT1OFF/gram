import { devNull } from "node:os";
import * as Effect from "effect/Effect";
import { readRef, repoTopOrFail, run } from "./checkpoint-git.ts";
import { IDENTITY_ENV, isValidCheckpointId } from "./checkpoints.ts";
import { CheckpointError, type ProcError } from "./errors.ts";
import { gitFailMsg } from "./exec.ts";
import type { Proc } from "./proc.ts";
import { remoteGit } from "./remote-git.ts";

const PUSH_TIMEOUT_MS = 120_000;

export const fail = (message: string) => Effect.fail(new CheckpointError({ message }));

export const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** A remote as `git push` takes it: a remote's name or a URL, never something read as an option. */
export const isPushRemote = (remote: string): boolean =>
  remote !== "" && !remote.startsWith("-") && !/[\s\0]/.test(remote);

/** The transports a push may use, as a clone on a host may: never a helper, a file or `git://`. */
export const WIP_PUSH_PROTOCOLS = "https:ssh";

/** What a remote kept of a thread's work, once fetched into a repository here. */
export interface WipKept {
  readonly ref: string;
  /** The commit the ref names. */
  readonly commit: string;
  /** The branch's tip when the work was kept; absent when the repository had no commit yet. */
  readonly head: string | undefined;
  /** Whether `commit` holds files beyond `head`: the working tree as it was. */
  readonly uncommitted: boolean;
}

export const QUIET = ["-c", `core.hooksPath=${devNull}`, "-c", "credential.interactive=false"];

export const network = (protocols: string) => ({
  timeoutMs: PUSH_TIMEOUT_MS,
  env: { GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: protocols },
});

export const networkGit = <A>(out: Effect.Effect<A, ProcError, Proc>) =>
  out.pipe(Effect.mapError((e) => new CheckpointError({ message: e.message })));

export const keptAt = (top: string, threadId: string, ref: string, oid: string) =>
  Effect.gen(function* () {
    const [committer, parents, subject] = (yield* run(top, [
      "log",
      "-1",
      "--format=%ce%x00%P%x00%s",
      oid,
    ])).stdout
      .replace(/\n$/, "")
      .split("\0");
    const above = (parents ?? "").split(" ").filter((parent) => parent !== "");
    const made =
      committer === IDENTITY_ENV.GIT_COMMITTER_EMAIL &&
      subject === `work in progress ${threadId}` &&
      above.length <= 1;
    return {
      ref,
      commit: oid,
      head: made ? above[0] : oid,
      uncommitted: made,
    } satisfies WipKept;
  });

const REMOTE_GIVES_NO_SUCH_COMMIT = /not our ref|unadvertised object/;

/**
 * Fetches the very commit a stop kept of the thread from `remote`, by its id, and says what it
 * holds; `undefined` when the remote doesn't have it or doesn't give out a commit by id. Fails when
 * the remote couldn't be asked, which is no word on the work. For work whose ref and branch are
 * both gone there, as a branch is once its pull request is merged: the remote still has the commit
 * through the pull request. No ref is made or moved.
 */
export const fetchKeptCommit = (
  repo: string,
  threadId: string,
  commit: string,
  remote = "origin",
  protocols: string = WIP_PUSH_PROTOCOLS,
) =>
  Effect.gen(function* () {
    if (!isValidCheckpointId(threadId)) return yield* fail("invalid thread id");
    if (!isPushRemote(remote)) return yield* fail("invalid remote");
    if (!OID.test(commit)) return yield* fail("invalid commit");
    const top = yield* repoTopOrFail(repo);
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
          commit,
        ],
        network(protocols),
      ),
    );
    if (fetched.status !== 0) {
      if (REMOTE_GIVES_NO_SUCH_COMMIT.test(fetched.stderr)) return undefined;
      return yield* fail(gitFailMsg(fetched, "git fetch failed"));
    }
    if ((yield* readRef(top, commit)).kind !== "commit") return undefined;
    return yield* keptAt(top, threadId, commit, commit);
  });
