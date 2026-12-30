import { devNull } from "node:os";
import * as Effect from "effect/Effect";
import { readRef, repoTopOrFail, run } from "./checkpoint-git.ts";
import { IDENTITY_ENV, isValidCheckpointId } from "./checkpoints.ts";
import { CheckpointError, type ProcError } from "./errors.ts";
import { git, gitFailMsg } from "./exec.ts";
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

/** The commit `ref` names at the remote now, asked of the remote itself; `undefined` for none. */
export const remoteRef = (top: string, remote: string, ref: string, protocols: string) =>
  Effect.gen(function* () {
    const out = yield* networkGit(
      remoteGit(top, ["ls-remote", "--end-of-options", remote, ref], network(protocols)),
    );
    if (out.status !== 0) return yield* fail(gitFailMsg(out, "git ls-remote failed"));
    for (const line of out.stdout.split("\n")) {
      const [oid, name] = line.trim().split(/\s+/);
      if (name === ref && oid !== undefined && OID.test(oid)) return oid;
    }
    return undefined;
  });

export const isAncestor = (top: string, ancestor: string, commit: string) =>
  git(top, ["merge-base", "--is-ancestor", ancestor, commit]).pipe(
    Effect.map((out) => out.status === 0),
    Effect.mapError((e) => new CheckpointError({ message: e.message })),
  );

/** What a remote kept of a thread's work, once fetched into a repository here. */
export interface WipKept {
  readonly ref: string;
  /** The commit the ref names. */
  readonly commit: string;
  /** The branch's tip when the work was kept; absent when the repository had no commit yet. */
  readonly head: string | undefined;
  /** Whether `commit` holds files beyond `head`: the working tree as it was. */
  readonly uncommitted: boolean;
  /**
   * The commit the remote's ref names, when that isn't `commit` but one made on top of it to get it
   * there (`carryWip`).
   */
  readonly carrier?: string;
}

export const QUIET = ["-c", `core.hooksPath=${devNull}`, "-c", "credential.interactive=false"];

export const network = (protocols: string) => ({
  timeoutMs: PUSH_TIMEOUT_MS,
  env: { GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: protocols },
});

export const networkGit = <A>(out: Effect.Effect<A, ProcError, Proc>) =>
  out.pipe(Effect.mapError((e) => new CheckpointError({ message: e.message })));

/** The message of the commit that carries a thread's work to the remote (`carryWip`). */
export const carriedSubject = (threadId: string) => `work in progress ${threadId}, carried`;

const commitAt = (top: string, oid: string) =>
  Effect.gen(function* () {
    const [committer, parents, subject] = (yield* run(top, [
      "log",
      "-1",
      "--format=%ce%x00%P%x00%s",
      oid,
    ])).stdout
      .replace(/\n$/, "")
      .split("\0");
    return {
      ours: committer === IDENTITY_ENV.GIT_COMMITTER_EMAIL,
      subject,
      parents: (parents ?? "").split(" ").filter((parent) => parent !== ""),
    };
  });

/** The commit of the thread's work that `oid` carries, when `carryWip` made it; else undefined. */
export const carriedBy = (top: string, threadId: string, oid: string) =>
  commitAt(top, oid).pipe(
    Effect.map(({ ours, subject, parents }) =>
      ours && subject === carriedSubject(threadId) && parents.length === 1 ? parents[0] : undefined,
    ),
  );

export const keptAt = (top: string, threadId: string, ref: string, oid: string) =>
  Effect.gen(function* () {
    const carried = yield* carriedBy(top, threadId, oid);
    const commit = carried ?? oid;
    const { ours, subject, parents } = yield* commitAt(top, commit);
    const made = ours && subject === `work in progress ${threadId}` && parents.length <= 1;
    return {
      ref,
      commit,
      head: made ? parents[0] : commit,
      uncommitted: made,
      ...(carried === undefined ? {} : { carrier: oid }),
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
