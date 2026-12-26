import { git, isValidGitRefCharset, Proc, type ProcShape, remoteGit } from "@gram/git";
import * as Effect from "effect/Effect";
import { withCloneLock } from "./clone-lock.ts";

const OWED = "gram.branchesOwed";
const INCOMING = "refs/gram/incoming/";
const EVERY_BRANCH = "+refs/heads/*:refs/remotes/origin/*";

export interface CloneLimits {
  readonly env: Readonly<Record<string, string>>;
  readonly fetchMs: number;
  readonly cloneMs: number;
}

export interface BranchesLater {
  /** Whether the clone has only some of its remote's branches yet. */
  readonly owed: (clone: string) => Effect.Effect<boolean>;
  /** Marks a clone just made of one branch as owing the rest; whether it is set to take them. */
  readonly mark: (clone: string) => Effect.Effect<boolean>;
  /** Fetches every branch, as a clone made whole has them. */
  readonly refresh: (clone: string) => Effect.Effect<void>;
  readonly has: (clone: string, branch: string) => Effect.Effect<boolean>;
  /** Fetches one branch of a clone that owes the rest; one the remote doesn't have is left out. */
  readonly one: (clone: string, branch: string) => Effect.Effect<void>;
  /**
   * Brings the branches a clone owes. What takes long, their objects, comes beside whoever uses the
   * clone meanwhile, under refs of its own; the clone is held only while its branches are set.
   */
  readonly rest: (clone: string) => Effect.Effect<void>;
}

/**
 * A clone made with only its remote's default branch, and the other branches brought once whoever
 * asked has gone on. The clone itself records that it owes them, so a host that went meanwhile, or
 * a fetch that failed, leaves them to the next call.
 */
export const branchesLater = (proc: ProcShape, limits: CloneLimits): BranchesLater => {
  const on = Effect.provideService(Proc, proc);
  const ran = (cwd: string, args: ReadonlyArray<string>, stdin?: string) =>
    on(git(cwd, args, stdin === undefined ? {} : { stdin })).pipe(
      Effect.map((out) => (out.status === 0 ? out.stdout : undefined)),
      Effect.orElseSucceed(() => undefined),
    );

  const owed = (clone: string) =>
    ran(clone, ["config", "--local", "--no-includes", "--type=bool", "--get", OWED]).pipe(
      Effect.map((said) => said?.trim() === "true"),
    );

  const mark = (clone: string) =>
    Effect.gen(function* () {
      const steps = [
        ["config", "--local", OWED, "true"],
        ["config", "--local", "--replace-all", "remote.origin.fetch", EVERY_BRANCH],
        ["config", "--local", "--unset-all", "remote.origin.tagOpt"],
      ];
      for (const step of steps) if ((yield* ran(clone, step)) === undefined) return false;
      return true;
    });

  const forget = (clone: string) =>
    Effect.gen(function* () {
      const refs = yield* ran(clone, ["for-each-ref", "--format=delete %(refname)", INCOMING]);
      if (refs !== undefined && refs !== "") yield* ran(clone, ["update-ref", "--stdin"], refs);
    });

  const refresh = (clone: string) =>
    Effect.gen(function* () {
      const owing = yield* owed(clone);
      const fetched = yield* on(
        remoteGit(
          clone,
          [
            "-c",
            "credential.interactive=false",
            "fetch",
            "--quiet",
            "--prune",
            "--end-of-options",
            "origin",
          ],
          { timeoutMs: owing ? limits.cloneMs : limits.fetchMs, env: limits.env },
        ),
      ).pipe(
        Effect.map((out) => out.status === 0),
        Effect.orElseSucceed(() => false),
      );
      if (!fetched || !owing) return;
      yield* ran(clone, ["config", "--local", "--unset-all", OWED]);
      yield* forget(clone);
    });

  const has = (clone: string, branch: string) =>
    ran(clone, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`]).pipe(
      Effect.map((said) => said !== undefined),
    );

  const bring = (clone: string, refspec: string, timeoutMs: number) =>
    on(
      remoteGit(
        clone,
        [
          "-c",
          "credential.interactive=false",
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          "--end-of-options",
          "origin",
          refspec,
        ],
        { timeoutMs, env: limits.env },
      ),
    ).pipe(Effect.ignore);

  const one = (clone: string, branch: string) =>
    isValidGitRefCharset(branch)
      ? bring(clone, `+refs/heads/${branch}:refs/remotes/origin/${branch}`, limits.fetchMs)
      : Effect.void;

  const settle = (clone: string) =>
    withCloneLock(
      clone,
      Effect.gen(function* () {
        if (yield* owed(clone)) yield* refresh(clone);
      }),
    );

  const rest = (clone: string) =>
    bring(clone, `+refs/heads/*:${INCOMING}*`, limits.cloneMs).pipe(
      Effect.andThen(settle(clone)),
      Effect.ensuring(forget(clone)),
    );

  return { owed, mark, refresh, has, one, rest };
};
