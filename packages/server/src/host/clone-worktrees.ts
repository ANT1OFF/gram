import {
  git,
  isValidGitRefCharset,
  remoteGit,
  Proc,
  takeUpOriginBranch,
  type CreatedWorktree,
  type ProcShape,
  WorktreeError,
  type Worktrees,
} from "@gram/git";
import * as Effect from "effect/Effect";
import { HOST_REPO_GIT_ENV } from "./repos.ts";
import { redactUrlCredentials } from "./remote-url.ts";
import { withCloneLock } from "./clone-lock.ts";
import { markNewWorktree } from "./worktree-hook-source.ts";

const tip = (repo: string, ref: string) =>
  git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).pipe(
    Effect.map((out) =>
      out.status === 0 && /^[a-f0-9]{40,64}$/i.test(out.stdout.trim())
        ? out.stdout.trim()
        : undefined,
    ),
  );

const createdWithSetup = (created: CreatedWorktree) =>
  created.reused || created.checkout.kind !== "worktree"
    ? Effect.succeed(created.checkout)
    : markNewWorktree(created.checkout.path).pipe(
        Effect.map((worktreeSetup) => ({ ...created.checkout, worktreeSetup })),
      );

/** Joined clones must honor an explicit base, including branches absent from a narrow refspec.
 * Keep this at the host boundary: its refs and credentials decide, never the main checkout's. */
export const cloneWorktrees = (
  proc: ProcShape,
  worktrees: Worktrees["Service"],
  extraEnv: Readonly<Record<string, string>> = {},
): Worktrees["Service"] => {
  const resolveBase = (repo: string, raw: string) =>
    Effect.gen(function* () {
      const base = raw.trim();
      const unavailable = () =>
        new WorktreeError({
          reason: "invalidRequest",
          dirty: false,
          message: `Base ${redactUrlCredentials(base)} isn't available on this machine. Push the branch to origin, or choose a base present here.`,
        });
      if (!isValidGitRefCharset(base)) return yield* unavailable();
      const remote = base.startsWith("refs/remotes/origin/")
        ? base.slice("refs/remotes/origin/".length)
        : base.startsWith("origin/")
          ? base.slice("origin/".length)
          : undefined;
      if (remote === undefined) {
        const oid = yield* tip(repo, base);
        if (oid !== undefined) {
          const local = yield* tip(repo, `refs/heads/${base}`);
          const tracked =
            local === undefined ? undefined : yield* tip(repo, `refs/remotes/origin/${base}`);
          if (local === undefined || tracked === undefined) return { ref: base, oid };
          const ancestor = yield* git(repo, ["merge-base", "--is-ancestor", local, tracked]);
          if (ancestor.status === 1) return { ref: base, oid };
          if (ancestor.status !== 0)
            return yield* new WorktreeError({
              reason: "failed",
              dirty: false,
              message: `Couldn't compare base ${base} with its origin on this machine.`,
            });
        } else if (base.startsWith("refs/") || /^[a-f0-9]{40,64}$/i.test(base))
          return yield* unavailable();
      }
      const name = remote ?? base;
      const valid = yield* git(repo, ["check-ref-format", `refs/heads/${name}`]);
      if (valid.status !== 0) return yield* unavailable();
      const fetched = yield* remoteGit(
        repo,
        [
          "-c",
          "credential.interactive=false",
          "fetch",
          "--quiet",
          "--end-of-options",
          "origin",
          `+refs/heads/${name}:refs/remotes/origin/${name}`,
        ],
        {
          timeoutMs: 2 * 60_000,
          env: { ...HOST_REPO_GIT_ENV, ...extraEnv, LC_ALL: "C" },
        },
      );
      if (fetched.status !== 0) {
        if (fetched.stderr.includes("couldn't find remote ref")) return yield* unavailable();
        return yield* new WorktreeError({
          reason: "failed",
          dirty: false,
          message: `Couldn't fetch base ${base} from origin on this machine: ${redactUrlCredentials(fetched.stderr.trim()).slice(0, 300) || "git fetch failed"}. Check the machine's network and repository access.`,
        });
      }
      const ref = `origin/${name}`;
      const oid = yield* tip(repo, `refs/remotes/${ref}`);
      return oid === undefined ? yield* unavailable() : { ref, oid };
    });
  return {
    ...worktrees,
    restore: (request) =>
      Effect.gen(function* () {
        const restored = yield* worktrees.restore(request);
        if (restored.kind === "branchGone") return restored;
        const worktreeSetup = yield* markNewWorktree(request.worktreeDir);
        return { ...restored, worktreeSetup };
      }).pipe(Effect.provideService(Proc, proc)),
    create: (request) =>
      withCloneLock(
        request.repoPath,
        Effect.gen(function* () {
          const taken =
            request.fromOrigin === undefined
              ? undefined
              : yield* takeUpOriginBranch(request.repoPath, request.branch ?? "", {
                  ifThere: request.fromOrigin === "ifThere",
                  timeoutMs: 2 * 60_000,
                  env: { ...HOST_REPO_GIT_ENV, ...extraEnv, LC_ALL: "C" },
                });
          if (taken !== undefined) {
            const created = yield* worktrees.create({ ...request, base: taken });
            return { ...created, checkout: yield* createdWithSetup(created) };
          }
          if (request.base === undefined) {
            const created = yield* worktrees.create(request);
            return { ...created, checkout: yield* createdWithSetup(created) };
          }
          const base = yield* resolveBase(request.repoPath, request.base);
          const existing =
            request.branch === undefined
              ? undefined
              : yield* tip(request.repoPath, `refs/heads/${request.branch}`);
          const created = yield* worktrees.create({ ...request, base: base.oid });
          const { base: _base, ...checkout } = yield* createdWithSetup(created);
          return {
            ...created,
            checkout: existing === undefined ? { ...checkout, base: base.ref } : checkout,
          };
        }).pipe(
          Effect.provideService(Proc, proc),
          Effect.mapError((error) =>
            error._tag === "WorktreeError"
              ? error
              : new WorktreeError({
                  reason: "failed",
                  dirty: false,
                  message: redactUrlCredentials(error.message),
                }),
          ),
        ),
      ),
  };
};
